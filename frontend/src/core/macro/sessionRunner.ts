import {materializeWorkflowWriterPdf} from './workflowWriterState';
import {useWriterV2Store} from '@/core/writer-v2/writerV2Store';
import type { MacroRecipe } from './types';
import type { MacroResourceLimits } from './resourceBudget';
import { executeMacroRecipe, type MacroExecutionResult } from './executor';
import { useSessionStore } from '@/core/session/store';
import { useMacroOutputQueueStore } from './outputQueueStore';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { commandBus } from '@/core/commands/bus';
import { materializePdfCommand } from '@/core/commands/types';
import { sameMacroPreview, snapshotMacroPreview, type MacroPreviewIdentity } from './previewIdentity';
import { analyzeMacroWorkflowRisk } from './risk';

export interface SessionMacroRunOptions {
  donorFiles?: Record<string, Uint8Array>;
  saveOutputs?: boolean;
  dryRun?: boolean;
  abortSignal?: AbortSignal;
  resourceLimits?: Partial<MacroResourceLimits>;
  now?: Date;
  /** Exact Test Run source identity; verified again after queue waiting. */
  expectedPreview?: MacroPreviewIdentity;
}

let runPromise: Promise<unknown> = Promise.resolve();

async function runMacroRecipeAgainstSessionNow(
  recipe: MacroRecipe,
  options?: SessionMacroRunOptions,
) {
  const session = useSessionStore.getState();

  if (!session.workingBytes || !session.fileName) {
    throw new Error('No active document in session');
  }

  const executionIdentity = snapshotMacroPreview(
    options?.expectedPreview?.recipeSignature ?? JSON.stringify(recipe),
    session,
  );
  if (
    options?.expectedPreview
    && !sameMacroPreview(options.expectedPreview, executionIdentity)
  ) {
    throw new Error('Document or selection changed after workflow Test Run; preview again.');
  }

  const dryRun = options?.dryRun === true || recipe.dryRun === true;
  const donorFiles = options?.donorFiles ?? {};
  const runtimeRecipe: MacroRecipe = dryRun
    ? {
        ...recipe,
        dryRun: true,
      }
    : recipe;

  const result = await executeMacroRecipe(
    runtimeRecipe,
    {
      workingBytes: session.workingBytes,
      pageCount: session.pageCount,
      selectedPages: session.selectedPages,
      currentPage: session.viewState.currentPage,
      fileName: session.fileName,
      donorFiles,
      now: options?.now ?? new Date(),
      options: {
        abortSignal: options?.abortSignal,
        resourceLimits: options?.resourceLimits,
        __detachedWriterPublication: !dryRun&&analyzeMacroWorkflowRisk(recipe).destructiveOps.includes('split_pages'),
        __writerFingerprint: !dryRun&&!analyzeMacroWorkflowRisk(recipe).destructiveOps.includes('split_pages')&&useWriterV2Store.getState().documentMeta?.mode!=='blankDocument'?session.documentKey??undefined:undefined,
      },
    },
  );

  const recoverCopy = async (message: string): Promise<MacroExecutionResult> => {
    let recoveredBytes=result.finalBytes;const recoveryWarnings:string[]=[];
    try{const materialized=await materializeWorkflowWriterPdf(recoveredBytes,result.stagedWriterState,recipe.editableFallback);recoveredBytes=materialized.bytes;recoveryWarnings.push(...materialized.warnings);}
    catch(error){recoveryWarnings.push('Editable recovery export failed; native PDF retained. '+String(error));}
    const outputs = [...result.outputFiles, { name: 'Recovered-' + (session.fileName ?? 'workflow.pdf'), bytes: recoveredBytes }];
    const custody=await useMacroOutputQueueStore.getState().enqueueDurableOutputs(outputs, { sourceKind: 'macro', sourceDocumentKey: session.documentKey ?? undefined, sourceRecipeId: recipe.id });
    return { ...result, status: 'failed', success: false, outcome: 'not_completed', recoveryOutcome: 'recovered', rolledBack: true, outputFiles: outputs, logs: [...result.logs, '[recovered-copy] ' + message,...recoveryWarnings,...(custody.warning?[custody.warning]:[])] };
  };
  if (!dryRun && result.recoveryOutcome === 'recovered' && result.outputFiles.length) {
    const custody=await useMacroOutputQueueStore.getState().enqueueDurableOutputs(result.outputFiles, {sourceKind:'macro',sourceDocumentKey:session.documentKey??undefined,sourceRecipeId:recipe.id});
    return custody.warning?{...result,logs:[...result.logs,'[output warning] '+custody.warning]}:result;
  }
  const executionSucceeded = result.status === undefined
    ? result.success !== false
    : result.status === 'success';

  // A compound Split can run completely, but its extracted pages must not
  // be lost if session-only output storage is cleared. Keep the original open
  // and publish both the remainder and every auxiliary PDF together.
  if(!dryRun && executionSucceeded && analyzeMacroWorkflowRisk(recipe).destructiveOps.includes('split_pages')) {
    const outputs=[{name:'Workflow-'+(session.fileName??'document.pdf'),bytes:result.finalBytes},...result.outputFiles];
    const custody=await useMacroOutputQueueStore.getState().enqueueDurableOutputs(outputs,{sourceKind:'macro',sourceDocumentKey:session.documentKey??undefined,sourceRecipeId:recipe.id});
    return {...result,outputFiles:outputs,outcome:result.outcome==='partially_completed'?'partially_completed':'completed_with_warnings',publicationMode:'separate_outputs' as const,logs:[...result.logs,'[output] Compound Split finished on a separate PDF; original unchanged. Save all queued PDFs.',...(custody.warning?[custody.warning]:[])]};
  }
  if (!dryRun && executionSucceeded && result.stepResults.length > 0 && result.stepResults.every(step=>step.skipped||step.status==='warning') && result.finalBytes===session.workingBytes && !result.outputFiles.length && result.stepResults.every(step=>!step.sideEffects.some(effect=>effect.type!=='log'))) {
    return {...result,outcome:'no_changes_applied' as const,logs:result.logs.some(message=>message.includes('No document changes were applied'))?result.logs:[...result.logs,'[warning] No document changes were applied.']};
  }
  if (!dryRun && executionSucceeded) {
    // A queued run may outlive the document or selection it originally read.
    // The command bus guards commit ownership; reject the stale source earlier.
    if (!sameMacroPreview(
      executionIdentity,
      snapshotMacroPreview(executionIdentity.recipeSignature, useSessionStore.getState()),
    )) {
      return recoverCopy('Document or selection changed; completed workflow retained as a separate copy.');
    }
    if (options?.abortSignal?.aborted) {
      return recoverCopy('Cancelled before commit; completed PDF retained separately.');
    }
    throwIfAborted(options?.abortSignal, 'macro session commit');

    if (options?.abortSignal?.aborted) {
      return recoverCopy('Cancelled before commit; completed PDF retained separately.');
    }

    const documentKey = session.documentKey;
    if (!documentKey) {
      return recoverCopy('The active document has no command identity; computed PDF retained separately.');
    }

    const binaryResourceId = 'macro:final-bytes';
    const commitResult = await commandBus.execute({
      workingBytes: session.workingBytes,
      command: materializePdfCommand(
        {
          type: 'APPLY_WORKING_COPY',
          payload: {
            binaryResourceId,
            nextPageCount: result.stepResults
              .flatMap((stepResult) => stepResult.sideEffects)
              .filter((effect) => effect.type === 'page_count_changed')
              .at(-1)?.newCount
              ?? useSessionStore.getState().pageCount,
            reason: `Ran macro recipe ${recipe.name}`,
            macro: {
              recipeId: recipe.id,
              recipeName: recipe.name,
              stepCount: recipe.steps.length,
            },
            selectedPages: result.selectedPages,
            nextCurrentPage: result.currentPage,
            pageLineage: result.pageLineage,
            macroWriterElements:result.stagedWriterState?.elements,
          },
        },
        'macro-runner',
        documentKey,
      ),
      resources: {
        binaries: {
          [binaryResourceId]: result.finalBytes,
        },
      },
      signal: options?.abortSignal,
    });

    if (commitResult.outcome === 'recovered' && result.stagedWriterState) return recoverCopy('Editable object commit recovered separately. '+commitResult.message);
    if (commitResult.outcome === 'recovered' && commitResult.artifacts?.length) {
      const recovered = commitResult.artifacts.filter(item => item.kind === 'pdf')
        .map(item => ({ name: item.name, bytes: item.bytes }));
      const outputFiles = [...result.outputFiles, ...recovered];
      // Recovery artifacts are explicitly queued, never automatically downloaded.
      // Even when saveOutputs is false, do not discard a completed recovery copy.
      await useMacroOutputQueueStore.getState().enqueueDurableOutputs(recovered, {
        sourceKind: 'macro', sourceDocumentKey: documentKey, sourceRecipeId: recipe.id,
      });
      if (options?.saveOutputs && result.outputFiles.length) await useMacroOutputQueueStore.getState().enqueueDurableOutputs(result.outputFiles, {
        sourceKind: 'macro', sourceDocumentKey: documentKey, sourceRecipeId: recipe.id,
      });
      return { ...result, status: 'failed', success: false, rolledBack: true, recoveryOutcome: 'recovered',
        outputFiles, logs: [...result.logs, '[recovered-copy] ' + commitResult.message] } satisfies MacroExecutionResult;
    }
    if (!commitResult.success) {
      if (commitResult.error?.code === 'CANCELLED') {
        return recoverCopy('Cancelled before commit; completed PDF retained separately.');
      }
      return recoverCopy(commitResult.error?.message ?? commitResult.message);
    }
  }

  if (!dryRun && options?.saveOutputs && executionSucceeded && result.outputFiles.length > 0) {
    // External filesystem/download writes are not transactional with the
    // document commit. Keep every output recoverable in the shared UI queue
    // instead of starting silent downloads that can fail after commit.
    await useMacroOutputQueueStore.getState().enqueueDurableOutputs(result.outputFiles, {
      sourceKind: 'macro',
      sourceDocumentKey: session.documentKey ?? undefined,
      sourceRecipeId: recipe.id,
    });
  }

  return result;
}

export async function runMacroRecipeAgainstSession(
  recipe: MacroRecipe,
  options?: SessionMacroRunOptions,
) {
  const run = runPromise.then(() => runMacroRecipeAgainstSessionNow(recipe, options));
  runPromise = run.catch(() => undefined);
  return run;
}
