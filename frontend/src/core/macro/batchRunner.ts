import { FileAdapter, type PickedPdfFileSource } from '@/adapters/file/FileAdapter';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { v4 as uuidv4 } from 'uuid';
import {
  createBatchPdfAdmissionEvidence,
  preflightBatchPdfSources,
  readAndValidateBatchPdfSource,
  type BatchPdfAdmissionEvidence,
  type BatchPdfEvidenceRecord,
  type BatchPdfPreflight,
  type BatchPdfRecordStatus,
  type ValidatedBatchPdf,
} from '@/core/admission/batchPdf';
import type { AdmissionDiagnostic, AdmissionMeasuredValue } from '@/core/admission/types';
import {
  isOperationCancelledError,
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import { log } from '@/core/logger/service';
import { executeMacroRecipe, type MacroExecutionOutcome } from './executor';
import type { MacroRecipe, MacroOutputFile } from './types';
import {interruptedWorkflowOutputs,publishWorkflowOutputs} from './workflowRecovery';

export type BatchOutputKind = 'working-copy' | 'auxiliary';

export interface BatchOutputManifestEntry {
  readonly outputIndex: number;
  readonly outputKind: BatchOutputKind;
  readonly originalOutputName?: string;
  readonly outputName: string;
  readonly outputBytes: number;
  readonly outputSha256: string;
  readonly outputPageCount: number;
  readonly outputDisposition: 'handoff-completed-unverified' | 'handoff-failed-unverified' | 'not-requested';
}

export interface BatchOutputArtifact {
  /** Unique ordinal within one source PDF: 0 is working copy, 1+ auxiliary. */
  readonly outputIndex: number;
  readonly outputKind: BatchOutputKind;
  readonly originalOutputName?: string;
  /** Exact picker ordinal. Duplicate input names remain distinct. */
  readonly inputIndex: number;
  readonly fileName: string;
  readonly inputPageCount: number;
  readonly sourceSha256: string;
  readonly outputSha256: string;
  readonly outputPageCount: number;
  readonly outputName: string;
  readonly batchRunId: string;
  readonly recipeId: string;
  readonly recipeSha256: string;
  /** Byte copy owned by the handoff, never used as proof of disk delivery. */
  readonly bytes: Uint8Array;
}

export interface BatchRunOptions {
  readonly sources: readonly PickedPdfFileSource[];
  readonly recipe: MacroRecipe;
  readonly continueOnError: boolean;
  readonly donorFiles?: Record<string, Uint8Array>;
  readonly selectAllPages?: boolean;
  readonly abortSignal?: AbortSignal;
  /** Recovery handoff is distinct from successful batch output custody. */
  readonly onRecoveryOutputs?: (recoveredOutputs:readonly MacroOutputFile[], identity:{inputIndex:number;fileName:string;sourceSha256:string;recipeId:string;recipeSha256:string;batchRunId:string})=>void|Promise<void>;
  /** Legacy one-output handoff. Multi-output runs require onOutputs. */
  readonly onOutput?: (
    output: BatchOutputArtifact,
  ) => void | Promise<void>;
  /** One atomic handoff for the complete set emitted by a single source PDF. */
  readonly onOutputs?: (
    outputs: readonly BatchOutputArtifact[],
  ) => void | Promise<void>;
}

interface BatchFileRecordBase {
  readonly inputIndex: number;
  /** Present for validated sources, absent when a source cannot be read. */
  readonly sourceSha256?: string;
  readonly fileName: string;
  readonly inputBytes: number;
  readonly status: BatchPdfRecordStatus;
  readonly logs: readonly string[];
}

export interface BatchFileSuccessRecord extends BatchFileRecordBase {
  readonly status: 'success';
  /** Custody success does not imply every requested operation completed. */
  readonly executionOutcome?: MacroExecutionOutcome;
  readonly pageCount: number;
  readonly sourceSha256: string;
  readonly outputBytes: number;
  readonly outputSha256: string;
  readonly outputName: string;
  readonly outputCount: number;
  readonly outputs: readonly BatchOutputManifestEntry[];
  /** Source processing succeeded; this is never evidence of a completed download. */
  readonly outputDisposition: 'handoff-completed-unverified' | 'not-requested';
}

export interface BatchFileFailureRecord extends BatchFileRecordBase {
  readonly status: 'failed';
  readonly pageCount?: number;
  readonly error: string;
  readonly outputName?: string;
  readonly outputSha256?: string;
  readonly outputDisposition?: 'handoff-failed-unverified';
  readonly outputs?: readonly BatchOutputManifestEntry[];
}

export interface BatchFileCancelledRecord extends BatchFileRecordBase {
  readonly status: 'cancelled';
  readonly pageCount?: number;
  readonly error: string;
}

export interface BatchFileNotRunRecord extends BatchFileRecordBase {
  readonly status: 'not-run';
  readonly reason: string;
}

export type BatchFileResultRecord =
  | BatchFileSuccessRecord
  | BatchFileFailureRecord
  | BatchFileCancelledRecord
  | BatchFileNotRunRecord;

export type BatchRunOutcome = 'completed' | 'rejected' | 'cancelled' | 'stopped';

export interface BatchRunResult {
  readonly outcome: BatchRunOutcome;
  readonly cancelled: boolean;
  readonly records: readonly BatchFileResultRecord[];
  readonly summary: {
    readonly selected: number;
    readonly processed: number;
    readonly succeeded: number;
    readonly partiallyCompleted?: number;
    readonly completedWithWarnings?: number;
    readonly noChangesApplied?: number;
    /** The sum of complete manifests produced by successful inputs only. */
    readonly outputsPrepared: number;
    /** Handoff to a caller, never evidence of an OS or browser file receipt. */
    readonly outputsHandedOff: number;
    readonly failed: number;
    readonly cancelled: number;
    readonly notRun: number;
  };
  readonly metadata: {
    readonly runId: string;
    readonly recipeId: string;
    readonly recipeSha256: string;
    readonly startedAt: string;
    readonly endedAt: string;
  };
  readonly evidence: BatchPdfAdmissionEvidence;
}

export async function runMacroBatch(options: BatchRunOptions): Promise<BatchRunResult> {
  const startedAt = new Date().toISOString();
  const runId = uuidv4();
  // Snapshot the recipe: edits between inputs must never change what the
  // report's exact recipe SHA-256 attests was executed.
  const recipeJson = JSON.stringify(options.recipe);
  if (!recipeJson) throw new Error('Batch recipe must be a serializable workflow.');
  const recipeSnapshot = JSON.parse(recipeJson) as MacroRecipe;
  const runOptions: BatchRunOptions = { ...options, recipe: recipeSnapshot };
  const recipeSha256 = await FileAdapter.hashBytes(
    new TextEncoder().encode(recipeJson),
  );
  const preflightResult = preflightBatchPdfSources(options.sources, options.abortSignal);
  const preflight = preflightResult.value;
  const measurements: AdmissionMeasuredValue[] = [...preflight.measurements];
  const diagnostics: AdmissionDiagnostic[] = [...preflight.diagnostics];
  const records: BatchFileResultRecord[] = [];

  // Metadata failures belong to the affected picker entries, not the
  // remaining valid sources. Preserve explicit stop-on-error semantics.
  const rejectedInputs=new Set(preflight.diagnostics.filter(d=>d.severity==='error'&&d.inputIndex!==undefined).map(d=>d.inputIndex));
  if (preflightResult.outcome !== 'ACCEPTED' && (preflightResult.outcome==='CANCELLED'||!options.continueOnError||rejectedInputs.size===preflight.inputs.length)) {
    const cancelled = preflightResult.outcome === 'CANCELLED';
    appendPreflightRejectionRecords(records, diagnostics, preflight, cancelled);
    return finishBatchRun({
      outcome: cancelled ? 'cancelled' : 'rejected',
      cancelled,
      records,
      measurements,
      diagnostics,
      preflight,
      recipeId: recipeSnapshot.id,
      recipeSha256,
      runId,
      startedAt,
    });
  }

  let outcome: BatchRunOutcome = 'completed';
  let cancelled = false;
  let nextInputIndex = 0;

  for (; nextInputIndex < preflight.sources.length; nextInputIndex += 1) {
    const source = preflight.sources[nextInputIndex];
    try {
      throwIfAborted(options.abortSignal, `batch input ${nextInputIndex}: before processing`);
      if(rejectedInputs.has(nextInputIndex)){
        const errors=preflight.diagnostics.filter(d=>d.inputIndex===nextInputIndex&&d.severity==='error');
        records.push(freezeRecord({inputIndex:nextInputIndex,fileName:source.file.name,inputBytes:source.file.size,status:'failed',error:firstDiagnosticMessage(errors,'Source metadata is not supported.'),logs:[]}));
        continue;
      }
      const validation = await readAndValidateBatchPdfSource(
        source,
        nextInputIndex,
        options.abortSignal,
      );
      measurements.push(...validation.measurements);
      diagnostics.push(...validation.diagnostics);

      if (validation.outcome !== 'ACCEPTED') {
        const error = firstDiagnosticMessage(validation.diagnostics, 'The selected PDF is invalid.');
        records.push(freezeRecord({
          inputIndex: nextInputIndex,
          fileName: source.file.name,
          inputBytes: source.file.size,
          status: 'failed',
          error,
          logs: [],
        }));
        if (!options.continueOnError) {
          outcome = 'stopped';
          nextInputIndex += 1;
          break;
        }
        if (options.abortSignal?.aborted) {
          cancelled = true;
          outcome = 'cancelled';
          diagnostics.push({
            severity: 'info',
            code: 'ADMISSION_CANCELLED',
            phase: 'COMMIT',
            inputIndex: nextInputIndex,
            message: 'Batch execution was cancelled after the current input was recorded.',
          });
          nextInputIndex += 1;
          break;
        }
        continue;
      }

      const record = await executeValidatedBatchPdf(
        validation.value,
        runOptions,
        runId,
        recipeSha256,
      );
      records.push(record);

      if (record.status === 'cancelled') {
        cancelled = true;
        outcome = 'cancelled';
        diagnostics.push({
          severity: 'info',
          code: 'ADMISSION_CANCELLED',
          phase: 'COMMIT',
          inputIndex: record.inputIndex,
          message: record.error,
        });
        nextInputIndex += 1;
        break;
      }
      if (record.status === 'failed') {
        diagnostics.push({
          severity: 'error',
          code: 'BATCH_MACRO_EXECUTION_FAILED',
          phase: 'VALIDATION',
          inputIndex: record.inputIndex,
          message: record.error,
        });
        if (!options.continueOnError) {
          outcome = 'stopped';
          nextInputIndex += 1;
          break;
        }
      }
      if (options.abortSignal?.aborted) {
        cancelled = true;
        outcome = 'cancelled';
        diagnostics.push({
          severity: 'info',
          code: 'ADMISSION_CANCELLED',
          phase: 'COMMIT',
          inputIndex: nextInputIndex,
          message: 'Batch execution was cancelled after the current input was recorded.',
        });
        nextInputIndex += 1;
        break;
      }
    } catch (error) {
      if (isOperationCancelledError(error)) {
        cancelled = true;
        outcome = 'cancelled';
        const message = error.message;
        records.push(freezeRecord({
          inputIndex: nextInputIndex,
          fileName: source.file.name,
          inputBytes: source.file.size,
          status: 'cancelled',
          error: message,
          logs: [],
        }));
        diagnostics.push({
          severity: 'info',
          code: 'ADMISSION_CANCELLED',
          phase: 'COMMIT',
          inputIndex: nextInputIndex,
          message,
        });
        nextInputIndex += 1;
        break;
      }

      const message = error instanceof Error ? error.message : String(error);
      records.push(freezeRecord({
        inputIndex: nextInputIndex,
        fileName: source.file.name,
        inputBytes: source.file.size,
        status: 'failed',
        error: message,
        logs: [],
      }));
      diagnostics.push({
        severity: 'error',
        code: 'ADMISSION_INTERNAL_FAILURE',
        phase: 'VALIDATION',
        inputIndex: nextInputIndex,
        message,
      });
      if (!options.continueOnError) {
        outcome = 'stopped';
        nextInputIndex += 1;
        break;
      }
    }
  }

  if (nextInputIndex < preflight.inputs.length) {
    const reason = cancelled
      ? 'Batch execution was cancelled before this input was read.'
      : 'Batch execution stopped after the first file failure.';
    appendNotRunRecords(records, diagnostics, preflight, nextInputIndex, reason);
  }

  return finishBatchRun({
    outcome,
    cancelled,
    records,
    measurements,
    diagnostics,
    preflight,
    recipeId: recipeSnapshot.id,
    recipeSha256,
    runId,
    startedAt,
  });
}

async function executeValidatedBatchPdf(
  input: ValidatedBatchPdf,
  options: BatchRunOptions,
  runId: string,
  recipeSha256: string,
): Promise<BatchFileSuccessRecord | BatchFileFailureRecord | BatchFileCancelledRecord> {
  throwIfAborted(options.abortSignal, `batch input ${input.inputIndex}: before digest`);
  const sourceSha256 = await FileAdapter.hashBytes(input.bytes);
  throwIfAborted(options.abortSignal, `batch input ${input.inputIndex}: before macro execution`);
  const executionPromise = executeMacroRecipe(
      options.recipe,
      {
        workingBytes: input.bytes,
        pageCount: input.pageCount,
        selectedPages: options.selectAllPages ? Array.from({length:input.pageCount},(_,i)=>i+1) : [],
        currentPage: 1,
        fileName: input.fileName,
        donorFiles: options.donorFiles ?? {},
        now: new Date(),
        options: {
          abortSignal: options.abortSignal,
          compactStepResults:true,
          __detachedWriterPublication: true,
        },
      },
    );
  // The production executor already bounds and isolates operations. Let it
  // return its recovery checkpoint instead of losing it in an outer abort race.
  const execution=await executionPromise;
  const runLogs=[...execution.logs];
  let recoveryPublished=false;
  async function recoverInterrupted(available?:readonly MacroOutputFile[]){
    if(recoveryPublished)return;
    const files=(available??interruptedWorkflowOutputs(execution,input.fileName)).filter(file=>file&&file.bytes instanceof Uint8Array&&file.bytes.byteLength>0);
    if(!files.length)return;
    const identity={inputIndex:input.inputIndex,fileName:input.fileName,sourceSha256,recipeId:options.recipe.id,recipeSha256,batchRunId:runId};
    const custody=await publishWorkflowOutputs(files,{sourceKind:'macro',sourceInputIndex:input.inputIndex,sourceFileName:input.fileName,sourceSha256,sourceRecipeId:options.recipe.id,sourceRecipeSha256:recipeSha256,batchRunId:runId},options.onRecoveryOutputs?items=>options.onRecoveryOutputs!(items,identity):undefined);
    recoveryPublished=true;
    runLogs.push('[recovered] '+custody.retained+' completed PDF(s) retained separately; batch input not marked successful.',...custody.warnings);
  }
  if(execution.recoveryOutcome==='recovered'||options.abortSignal?.aborted){await recoverInterrupted();}
  const logs = Object.freeze([...runLogs]);
  if (execution.status === 'cancelled'||options.abortSignal?.aborted) {
    return freezeRecord({
      inputIndex: input.inputIndex,
      fileName: input.fileName,
      inputBytes: input.sourceBytes,
      pageCount: input.pageCount,
      sourceSha256,
      status: 'cancelled',
      error: execution.logs.at(-1) ?? 'Batch macro execution was cancelled.',
      logs,
    });
  }
  if (!execution.success) {
    return freezeRecord({
      inputIndex: input.inputIndex,
      fileName: input.fileName,
      inputBytes: input.sourceBytes,
      pageCount: input.pageCount,
      sourceSha256,
      status: 'failed',
      error: execution.logs.at(-1) ?? `Macro ${execution.status ?? 'failed'}.`,
      logs,
    });
  }

  try {
  // Prepare every PDF and its digest before the first handoff. In particular,
  // never enqueue the working copy while a later auxiliary is unaccounted for.
  const output = new Uint8Array(execution.finalBytes);
  const outputBytes = output.byteLength;
  // A digest witnesses bytes but does not establish they are a readable PDF.
  // Verify the complete primary before any child is considered for custody.
  const primaryValidation = await validateEmittedBatchPdf(
    output, 0, options.abortSignal,
  );
  if (!primaryValidation.valid) {
    return freezeRecord({
      inputIndex: input.inputIndex,
      fileName: input.fileName,
      inputBytes: input.sourceBytes,
      pageCount: input.pageCount,
      sourceSha256,
      status: 'failed',
      error: primaryValidation.error,
      logs,
    });
  }
  const outputSha256 = await FileAdapter.hashBytes(output);
  const outputName = buildBatchOutputName(
    input.inputIndex, input.fileName, options.recipe.id, sourceSha256,
  );
  const commonIdentity = {
    inputIndex: input.inputIndex,
    fileName: input.fileName,
    inputPageCount: input.pageCount,
    sourceSha256,
    batchRunId: runId,
    recipeId: options.recipe.id,
    recipeSha256,
  };
  const artifacts: BatchOutputArtifact[] = [{
    ...commonIdentity,
    outputIndex: 0,
    outputKind: 'working-copy',
    outputPageCount: primaryValidation.pageCount,
    outputSha256,
    outputName,
    bytes: output,
  }];
  for (let index = 0; index < execution.outputFiles.length; index += 1) {
    throwIfAborted(options.abortSignal, `batch input ${input.inputIndex}: before auxiliary ${index + 1}`);
    const sourceOutput = execution.outputFiles[index];
    if (!sourceOutput || !(sourceOutput.bytes instanceof Uint8Array)) {
      await recoverInterrupted(artifacts.map(item=>({name:item.outputName,bytes:item.bytes})));
      return freezeRecord({
        inputIndex: input.inputIndex,
        fileName: input.fileName,
        inputBytes: input.sourceBytes,
        pageCount: input.pageCount,
        sourceSha256,
        status: 'failed',
        error: `BATCH_AUXILIARY_PDF_INVALID: output ${index + 1} has no PDF bytes; completed PDFs retained separately.`,
        logs:Object.freeze([...runLogs]),
      });
    }
    const bytes = new Uint8Array(sourceOutput.bytes);
    const auxiliaryValidation = await validateEmittedBatchPdf(
      bytes, index + 1, options.abortSignal,
    );
    if (!auxiliaryValidation.valid) {
      await recoverInterrupted(artifacts.map(item=>({name:item.outputName,bytes:item.bytes})));
      return freezeRecord({
        inputIndex: input.inputIndex,
        fileName: input.fileName,
        inputBytes: input.sourceBytes,
        pageCount: input.pageCount,
        sourceSha256,
        status: 'failed',
        error: auxiliaryValidation.error,
        logs:Object.freeze([...runLogs]),
      });
    }
    artifacts.push({
      ...commonIdentity,
      outputIndex: index + 1,
      outputKind: 'auxiliary',
      outputPageCount: auxiliaryValidation.pageCount,
      originalOutputName: sourceOutput.name,
      outputSha256: await FileAdapter.hashBytes(bytes),
      outputName: buildBatchAuxiliaryOutputName(
        input.inputIndex, input.fileName, options.recipe.id, sourceSha256,
        index + 1, sourceOutput.name,
      ),
      bytes,
    });
  }
  const manifest = (
    disposition: BatchOutputManifestEntry['outputDisposition'],
  ): readonly BatchOutputManifestEntry[] => Object.freeze(artifacts.map((item) =>
    Object.freeze({
      outputIndex: item.outputIndex,
      outputKind: item.outputKind,
      ...(item.originalOutputName === undefined
        ? {} : { originalOutputName: item.originalOutputName }),
      outputName: item.outputName,
      outputBytes: item.bytes.byteLength,
      outputSha256: item.outputSha256,
      outputPageCount: item.outputPageCount,
      outputDisposition: disposition,
    }),
  ));

  if (options.onOutputs && options.onOutput) {
    await recoverInterrupted(artifacts.map(item=>({name:item.outputName,bytes:item.bytes})));
    return freezeRecord({
      inputIndex: input.inputIndex,
      fileName: input.fileName,
      inputBytes: input.sourceBytes,
      pageCount: input.pageCount,
      sourceSha256,
      outputName,
      outputSha256,
      outputs: manifest('handoff-failed-unverified'),
      outputDisposition: 'handoff-failed-unverified',
      status: 'failed',
      error: 'BATCH_OUTPUT_CONTRACT_AMBIGUOUS: choose one batch handoff callback. Completed PDFs retained separately.',
      logs:Object.freeze([...runLogs]),
    });
  }
  if (artifacts.length > 1 && !options.onOutputs) {
    await recoverInterrupted(artifacts.map(item=>({name:item.outputName,bytes:item.bytes})));
    return freezeRecord({
      inputIndex: input.inputIndex,
      fileName: input.fileName,
      inputBytes: input.sourceBytes,
      pageCount: input.pageCount,
      sourceSha256,
      outputName,
      outputSha256,
      outputs: manifest('handoff-failed-unverified'),
      outputDisposition: 'handoff-failed-unverified',
      status: 'failed',
      error: `BATCH_MULTI_OUTPUT_HANDOFF_REQUIRED: ${artifacts.length} PDFs need one atomic onOutputs callback; completed PDFs retained separately.`,
      logs:Object.freeze([...runLogs]),
    });
  }

  throwIfAborted(options.abortSignal, `batch input ${input.inputIndex}: before output handoff`);
  // A resolved callback establishes in-session custody, NOT durable disk receipt.
  try {
    if (options.onOutputs) {
      await options.onOutputs(artifacts);
    } else if (options.onOutput) {
      await options.onOutput(artifacts[0]);
    }
  } catch (error) {
    await recoverInterrupted();
    const reason = error instanceof Error ? error.message : String(error);
    const details = {
      inputIndex: input.inputIndex,
      fileName: input.fileName,
      inputBytes: input.sourceBytes,
      pageCount: input.pageCount,
      sourceSha256,
      error: reason,
      logs:Object.freeze([...runLogs]),
    };
    if (isOperationCancelledError(error)) {
      return freezeRecord({ ...details, status: 'cancelled' as const });
    }
    return freezeRecord({
      ...details,
      outputName,
      outputSha256,
      outputs: manifest('handoff-failed-unverified'),
      outputDisposition: 'handoff-failed-unverified' as const,
      status: 'failed' as const,
    });
  }

  const disposition = options.onOutputs || options.onOutput
    ? 'handoff-completed-unverified' as const
    : 'not-requested' as const;
  return freezeRecord({
    inputIndex: input.inputIndex,
    fileName: input.fileName,
    inputBytes: input.sourceBytes,
    pageCount: input.pageCount,
    sourceSha256,
    outputBytes,
    outputSha256,
    outputName,
    outputCount: artifacts.length,
    outputs: manifest(disposition),
    outputDisposition: disposition,
    status: 'success',
    executionOutcome: execution.outcome ?? 'completed',
    logs,
  });
  }catch(error){
    if(!isOperationCancelledError(error))throw error;
    await recoverInterrupted();
    return freezeRecord({inputIndex:input.inputIndex,fileName:input.fileName,inputBytes:input.sourceBytes,pageCount:input.pageCount,sourceSha256,status:'cancelled',error:String(error),logs:Object.freeze([...runLogs])});
  }
}

function appendPreflightRejectionRecords(
  records: BatchFileResultRecord[],
  diagnostics: AdmissionDiagnostic[],
  preflight: BatchPdfPreflight,
  cancelled: boolean,
): void {
  for (const input of preflight.inputs) {
    const inputErrors = preflight.diagnostics.filter(
      (diagnostic) => diagnostic.inputIndex === input.inputIndex && diagnostic.severity === 'error',
    );
    if (!cancelled && inputErrors.length > 0) {
      records.push(freezeRecord({
        inputIndex: input.inputIndex,
        fileName: input.fileName,
        inputBytes: input.sourceBytes,
        status: 'failed',
        error: firstDiagnosticMessage(inputErrors, 'Batch metadata preflight failed.'),
        logs: [],
      }));
      continue;
    }
    const reason = cancelled
      ? 'Batch execution was cancelled during metadata preflight.'
      : 'The complete selection was rejected during metadata preflight.';
    records.push(freezeRecord({
      inputIndex: input.inputIndex,
      fileName: input.fileName,
      inputBytes: input.sourceBytes,
      status: 'not-run',
      reason,
      logs: [],
    }));
    diagnostics.push({
      severity: 'info',
      code: 'BATCH_FILE_NOT_RUN',
      phase: 'METADATA_PREFLIGHT',
      inputIndex: input.inputIndex,
      message: reason,
    });
  }
}

function appendNotRunRecords(
  records: BatchFileResultRecord[],
  diagnostics: AdmissionDiagnostic[],
  preflight: BatchPdfPreflight,
  startIndex: number,
  reason: string,
): void {
  for (let inputIndex = startIndex; inputIndex < preflight.inputs.length; inputIndex += 1) {
    const input = preflight.inputs[inputIndex];
    records.push(freezeRecord({
      inputIndex,
      fileName: input.fileName,
      inputBytes: input.sourceBytes,
      status: 'not-run',
      reason,
      logs: [],
    }));
    diagnostics.push({
      severity: 'info',
      code: 'BATCH_FILE_NOT_RUN',
      phase: 'COMMIT',
      inputIndex,
      message: reason,
    });
  }
}

function finishBatchRun(input: {
  readonly outcome: BatchRunOutcome;
  readonly cancelled: boolean;
  readonly records: readonly BatchFileResultRecord[];
  readonly measurements: readonly AdmissionMeasuredValue[];
  readonly diagnostics: readonly AdmissionDiagnostic[];
  readonly preflight: BatchPdfPreflight;
  readonly recipeId: string;
  readonly recipeSha256: string;
  readonly runId: string;
  readonly startedAt: string;
}): BatchRunResult {
  const records = Object.freeze([...input.records]);
  const summary = Object.freeze({
    selected: input.preflight.selectedFileCount,
    processed: records.filter((record) => record.status !== 'not-run').length,
    succeeded: records.filter(record => record.status === 'success' && (!record.executionOutcome || record.executionOutcome === 'completed' || record.executionOutcome === 'completed_with_warnings')).length,
    partiallyCompleted: records.filter(record => record.status === 'success' && record.executionOutcome === 'partially_completed').length,
    completedWithWarnings: records.filter(record => record.status === 'success' && record.executionOutcome === 'completed_with_warnings').length,
    noChangesApplied: records.filter(record => record.status === 'success' && record.executionOutcome === 'no_changes_applied').length,
    outputsPrepared: records.reduce((sum, record) =>
      sum + (record.status === 'success' ? record.outputCount : 0), 0),
    outputsHandedOff: records.reduce((sum, record) =>
      sum + (record.status === 'success' && record.outputDisposition === 'handoff-completed-unverified'
        ? record.outputCount : 0), 0),
    failed: records.filter((record) => record.status === 'failed').length,
    cancelled: records.filter((record) => record.status === 'cancelled').length,
    notRun: records.filter((record) => record.status === 'not-run').length,
  });
  const evidenceRecords: BatchPdfEvidenceRecord[] = records.map((record) => ({
    inputIndex: record.inputIndex,
    fileName: record.fileName,
    sourceBytes: record.inputBytes,
    ...(record.status !== 'not-run' && 'pageCount' in record && typeof record.pageCount === 'number'
      ? { pageCount: record.pageCount }
      : {}),
    ...(record.sourceSha256 ? { sourceSha256: record.sourceSha256 } : {}),
    ...(record.status === 'success' ? {
      outputSha256: record.outputSha256,
      outputName: record.outputName,
      outputDisposition: record.outputDisposition,
      outputCount: record.outputCount,
      outputs: record.outputs,
    } : record.status === 'failed' && record.outputDisposition ? {
      outputSha256: record.outputSha256,
      outputName: record.outputName,
      outputDisposition: record.outputDisposition,
      ...(record.outputs ? { outputs: record.outputs } : {}),
    } : {}),
    status: record.status,
  }));
  const evidence = createBatchPdfAdmissionEvidence({
    preflight: input.preflight,
    records: evidenceRecords,
    measurements: input.measurements,
    diagnostics: input.diagnostics,
    cancelled: input.cancelled,
  });
  const result: BatchRunResult = Object.freeze({
    outcome: input.outcome,
    cancelled: input.cancelled,
    records,
    summary,
    metadata: Object.freeze({
      runId: input.runId,
      recipeId: input.recipeId,
      recipeSha256: input.recipeSha256,
      startedAt: input.startedAt,
      endedAt: new Date().toISOString(),
    }),
    evidence,
  });

  log('macro', 'Batch macro run completed', {
    recipeId: input.recipeId,
    outcome: input.outcome,
    selected: summary.selected,
    succeeded: summary.succeeded,
    failed: summary.failed,
    cancelled: summary.cancelled,
    notRun: summary.notRun,
    aggregateSourceBytes: input.preflight.aggregateSourceBytes,
    outputsPrepared: summary.outputsPrepared,
    outputsHandedOff: summary.outputsHandedOff,
  });
  return result;
}

/**
 * Stable within the selected batch: picker index plus source digest prevents
 * ambiguity even for two files with the same name. No filename is an identity.
 */
export function buildBatchOutputName(
  inputIndex: number,
  fileName: string,
  recipeId: string,
  sourceSha256: string,
): string {
  const safe = (raw: string, fallback: string) =>
    raw.trim().toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-|-$/g, '') || fallback;
  const sourceDigest = sourceSha256.replace(/^sha256:/, '');
  if (!/^[a-f0-9]{64}$/.test(sourceDigest)) {
    throw new Error('Batch output naming requires a verified SHA-256 source digest.');
  }
  if (!Number.isSafeInteger(inputIndex) || inputIndex < 0) {
    throw new Error('Batch output naming requires a valid source ordinal.');
  }
  return `${String(inputIndex + 1).padStart(3, '0')}-${safe(fileName.replace(/\.pdf$/i, ''), 'document')}-${safe(recipeId, 'workflow')}-${sourceDigest.slice(0,12)}.pdf`;
}

export function buildBatchAuxiliaryOutputName(
  inputIndex: number,
  fileName: string,
  recipeId: string,
  sourceSha256: string,
  outputIndex: number,
  originalName: string,
): string {
  if (!Number.isSafeInteger(outputIndex) || outputIndex < 1) {
    throw new Error('Auxiliary PDF requires an index greater than zero.');
  }
  // A macro-supplied output name is an audit label, never a filesystem path.
  const leaf = originalName.split(/[\\/]/).at(-1) ?? '';
  const safeLeaf = leaf.replace(/\.pdf$/i, '')
    .trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '').slice(0, 72) || 'generated';
  const parent = buildBatchOutputName(inputIndex, fileName, recipeId, sourceSha256)
    .replace(/\.pdf$/i, '');
  return `${parent}-aux-${String(outputIndex).padStart(3, '0')}-${safeLeaf}.pdf`;
}

type EmittedPdfValidation =
  | { valid: true; pageCount: number }
  | { valid: false; error: string };

/**
 * A `%PDF-` prefix is not proof that emitted bytes are parseable. Use the
 * exact PDF parsing adapter already required by source admission, then
 * enforce a positive integer page count before *any* output is handed off.
 * Cancellation is propagated rather than mislabeled as corruption.
 */
export async function validateEmittedBatchPdf(
  bytes: Uint8Array,
  outputIndex: number,
  abortSignal?: AbortSignal,
): Promise<EmittedPdfValidation> {
  const kind = outputIndex === 0 ? 'PRIMARY' : 'AUXILIARY';
  if (!hasBatchPdfSignature(bytes)) {
    return {
      valid: false,
      error: `BATCH_${kind}_PDF_INVALID: output ${outputIndex} lacks a PDF header; no files were handed off.`,
    };
  }
  throwIfAborted(abortSignal, `batch output ${outputIndex}: before native PDF parse`);
  let pageCount: number;
  try {
    pageCount = await PdfEditAdapter.countPages(bytes, { signal: abortSignal });
  } catch (error) {
    if (isOperationCancelledError(error)) throw error;
    return {
      valid: false,
      error: `BATCH_${kind}_PDF_INVALID: output ${outputIndex} cannot be parsed as a PDF; no files were handed off.`,
    };
  }
  throwIfAborted(abortSignal, `batch output ${outputIndex}: after native PDF parse`);
  if (!Number.isInteger(pageCount) || pageCount < 1) {
    return {
      valid: false,
      error: `BATCH_${kind}_PDF_INVALID: output ${outputIndex} has no valid PDF pages; no files were handed off.`,
    };
  }
  return { valid: true, pageCount };
}

function hasBatchPdfSignature(bytes: Uint8Array): boolean {
  const marker = [37, 80, 68, 70, 45]; // %PDF-
  for (let i = 0; i <= Math.min(bytes.byteLength, 1024) - marker.length; i += 1) {
    if (marker.every((value, offset) => bytes[i + offset] === value)) return true;
  }
  return false;
}

function firstDiagnosticMessage(
  diagnostics: readonly AdmissionDiagnostic[],
  fallback: string,
): string {
  return diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message ?? fallback;
}

function freezeRecord<T extends BatchFileResultRecord>(record: T): T {
  return Object.freeze({
    ...record,
    logs: Object.freeze([...record.logs]),
  }) as unknown as T;
}
