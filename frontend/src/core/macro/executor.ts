import {v4 as uuidv4} from 'uuid';
import {hasWorkflowProject} from './workflowProjectDependencies';
import {WorkflowDependencyExecution} from './workers/dependencyExecution';
import {WorkflowPdfExecution} from './workers/workflowPdfExecution';
import {WorkflowFindOcrCache} from './psIsonote/workflowOcrText';
import {materializeWorkflowWriterPdf,prepareDetachedWorkflowSource,type WorkflowWriterState} from './workflowWriterState';
import {workflowVariableEntries} from './runtimeVariables';
import {planDeferredPdfEdit} from './deferredPdfEdits';
import {advanceMacroPageLineage} from './pageLineage';
import { executeMacroStep, progressiveExecution } from './executeStep';
import { createWorkflowStepResourceResolver, resolveWorkflowResources } from './resources/workflowAssets';
import './register-all';
import { initialMacroPageLineage } from './pageLineage';
import type { MacroPageLineageEntry } from './pageLineage';
import {compactMacroStepResult,type MacroMutableState,type StepResult} from './registry';
import { macroValidator } from './validator';
import { templateVarEngine } from './template-vars';
import type {
  MacroDryRunDiff,
  MacroRecipe,
  MacroStep,
  MacroExecutionContext,
} from './types';
import { simulateMacroDryRun } from './dry-run';
import {
  applyMacroSideEffects,
  beginMacroTransaction,
  buildMacroRollbackMessage,
  rollbackMacroTransaction,
} from './transaction';
import {
  assertMacroInputResources,
  inspectMacroRecipeBudget,
  MacroExecutionBudget,
  MacroResourceLimitError,
} from './resourceBudget';
import {
  isOperationCancelledError,
  OperationCancelledError,
} from '@/core/cancellation/operationCancellation';

export type MacroExecutionStatus = 'success' | 'failed' | 'cancelled' | 'timed-out';

export type MacroExecutionOutcome = 'completed' | 'completed_with_warnings' | 'partially_completed' | 'not_completed' | 'no_changes_applied';

export interface MacroExecutionResult {
  /**
   * Real executor results always include status. It remains optional only for
   * compatibility with older integrations and tests that supplied success alone.
   */
  status?: MacroExecutionStatus;
  success: boolean;
  /** Success means a usable result exists; outcome distinguishes incomplete work. */
  outcome?: MacroExecutionOutcome;
  outputFiles: { name: string; bytes: Uint8Array }[];
  stepResults: StepResult[];
  validationErrors?: import('./validator').ValidationError[];
  finalBytes: Uint8Array;
  logs: string[];
  selectedPages: number[];
  currentPage?: number;
  pageLineage?: MacroPageLineageEntry[];
  rolledBack?: boolean;
  recoveryOutcome?: 'recovered';
  publicationMode?: 'separate_outputs';
  stagedWriterState?:WorkflowWriterState;
  /** Runtime-only prepared native remainder, never embedded in an exported PDF. */
  preparedLiveSplit?:{bytes:Uint8Array;elements:WorkflowWriterState['elements']};
  cancelled?: boolean;
  timedOut?: boolean;
  dryRunDiff?: MacroDryRunDiff;
}

export interface ExecutionProgress {
  current: number;
  total: number;
  currentOp: string;
}

function failedBeforeExecution(
  ctx: MacroExecutionContext,
  error: MacroResourceLimitError,
): MacroExecutionResult {
  const timedOut = error.code === 'MACRO_EXECUTION_TIMEOUT';
  return {
    status: timedOut ? 'timed-out' : 'failed',
    success: false,
    outputFiles: [],
    stepResults: [{ status: 'error', message: error.message, sideEffects: [] }],
    finalBytes: ctx.workingBytes,
    logs: [`[resource-limit:${error.code}] ${error.message}`],
    selectedPages: ctx.selectedPages,
    timedOut,
  };
}

function cancelledBeforeExecution(
  ctx: MacroExecutionContext,
  error: OperationCancelledError,
): MacroExecutionResult {
  return {
    status: 'cancelled',
    success: false,
    outputFiles: [],
    stepResults: [{ status: 'error', message: error.message, sideEffects: [] }],
    finalBytes: ctx.workingBytes,
    logs: [`[cancelled] ${error.message}`],
    selectedPages: ctx.selectedPages,
    cancelled: true,
    rolledBack: true,
  };
}

export async function executeMacroRecipe(
  recipe: MacroRecipe,
  ctx: MacroExecutionContext,
  onProgress?: (progress: ExecutionProgress) => void,
): Promise<MacroExecutionResult> {
  const cache=new WorkflowFindOcrCache();
  const mutation=new WorkflowPdfExecution(recipe.pdfMutationMode??(typeof Worker==='undefined'?'legacy':'worker'),recipe.pdfWorkerRecovery??'main',recipe.pdfCheckpointMode??'incremental');
  const dependencies=new WorkflowDependencyExecution();
  mutation.remember(ctx.workingBytes,ctx.pageCount);
  try{return await executeMacroRecipeWithResources(recipe,{...ctx,options:{...ctx.options,__dependencies:dependencies}},cache,mutation,onProgress);}
  finally{dependencies.dispose();mutation.dispose();await cache.dispose();}
}

async function executeMacroRecipeWithResources(
  recipe:MacroRecipe,ctx:MacroExecutionContext,cache:WorkflowFindOcrCache,mutation:WorkflowPdfExecution,onProgress?: (progress: ExecutionProgress) => void,
):Promise<MacroExecutionResult>{
  const resourceLimits = ctx.options?.resourceLimits;
  let budget: MacroExecutionBudget;
  let resourceWarnings: string[] = [];
  const progressive = progressiveExecution(ctx);

  try {
    budget = new MacroExecutionBudget(resourceLimits, ctx.options?.abortSignal);
    budget.checkpoint('macro start');
    inspectMacroRecipeBudget(recipe, resourceLimits);
    assertMacroInputResources(ctx.workingBytes, {}, resourceLimits);
    // Preview and explicitly requested legacy atomic runs retain their existing
    // eager contract. Progressive production runs resolve only active steps.
    if(recipe.dryRun||!progressive){
      const resolved=await budget.run(resolveWorkflowResources(recipe,ctx.donorFiles,undefined,false,ctx.options?.abortSignal),'workflow resource resolution');
      ctx={...ctx,donorFiles:resolved.files};resourceWarnings=resolved.warnings;
      assertMacroInputResources(ctx.workingBytes,ctx.donorFiles,resourceLimits);
    }
    budget.checkpoint('workflow resources resolved');
  } catch (error) {
    if (isOperationCancelledError(error)) return cancelledBeforeExecution(ctx, error);
    if (error instanceof MacroResourceLimitError) return failedBeforeExecution(ctx, error);
    throw error;
  }

  const validation = macroValidator.validate(recipe);

  if (!validation.valid && (!progressive || recipe.dryRun || validation.errors.some(error => error.stepIndex < 0))) {
    return {
      status: 'failed',
      success: false,
      outputFiles: [],
      stepResults: [],
      validationErrors: validation.errors,
      finalBytes: ctx.workingBytes,
      logs: validation.errors.map((error) =>
        `[step ${error.stepIndex}] ${error.op}.${error.field}: ${error.message}`,
      ),
      selectedPages: ctx.selectedPages,
    };
  }

  let acceptCheckpoints=true;
  let latestCheckpoint: {bytes:Uint8Array; outputs:MacroExecutionResult['outputFiles'];writer?:WorkflowWriterState} | undefined;
  const runtimeContext: MacroExecutionContext = {
    ...ctx,
    options: {
      ...ctx.options,
      pageTargetRecovery: recipe.pageTargetRecovery ?? ctx.options?.pageTargetRecovery,
      editableFallback: recipe.editableFallback ?? ctx.options?.editableFallback ?? 'visible',
      __writerFingerprint: ctx.options?.__writerFingerprint ?? (ctx.options?.__detachedWriterPublication ? uuidv4() : undefined),
      __runtimeBudget: budget,
      __findOcrCache: cache,
      __pdfMutation: mutation,
      __resolveStepResources: progressive?createWorkflowStepResourceResolver(ctx.donorFiles??{},budget.limits,ctx.options?.abortSignal):undefined,
      __onCommittedStep: state => {
        // Adapters publish new immutable byte arrays; retain references, not
        // full copies at every nested step. Bookkeeping arrays are copied.
        if(!acceptCheckpoints)return;
        budget.checkpoint('completed step checkpoint');
        latestCheckpoint={bytes:state.workingBytes,outputs:[...state.outputFiles],writer:state.writerState};
      },
    },
  };

  if (recipe.dryRun === true) {
    try {
      const dryRunReport = await budget.run(
        simulateMacroDryRun(recipe, {
          workingBytes: ctx.workingBytes,
          pageCount: ctx.pageCount,
          selectedPages: ctx.selectedPages,
          currentPage: ctx.currentPage,
          now: ctx.now,
          fileName: ctx.fileName,
          donorFiles: ctx.donorFiles,
        }),
        'dry run',
      );
      budget.checkpoint('dry run result');

      return {
        status: dryRunReport.valid ? 'success' : 'failed',
        success: dryRunReport.valid,
        outputFiles: [],
        stepResults: [],
        finalBytes: ctx.workingBytes,
        logs: [...resourceWarnings, ...dryRunReport.diff.logs],
        selectedPages: ctx.selectedPages,
        dryRunDiff: dryRunReport.diff,
      };
    } catch (error) {
      if (isOperationCancelledError(error)) return cancelledBeforeExecution(ctx, error);
      if (error instanceof MacroResourceLimitError) return failedBeforeExecution(ctx, error);
      throw error;
    }
  }

  const defaultVars = templateVarEngine.buildDefaultVars({
    fileName: ctx.fileName,
    pageCount: ctx.pageCount,
    now: ctx.now,
  });

  // Adopt supported pre-existing editable source objects for detached runs.
  // The immutable host remains the recovery authority until a usable result is published.
  let sourceBytes=ctx.workingBytes;
  let sourceWriter:WorkflowWriterState|undefined=ctx.options?.__detachedWriterPublication?ctx.options.__detachedSourceWriter:undefined;
  const sourceRecovery:MacroExecutionResult['outputFiles']=[];
  if(ctx.options?.__detachedWriterPublication&&runtimeContext.options?.__writerFingerprint&&!sourceWriter){
    try{
      const prepared=await budget.run(prepareDetachedWorkflowSource(ctx.workingBytes,ctx.pageCount,runtimeContext.options.__writerFingerprint,ctx.options?.abortSignal),'detached source adoption');
      resourceWarnings.push(...prepared.warnings);
      if(prepared.unsupported){
        if(runtimeContext.options.editableFallback==='skip')return {status:'success',success:true,outcome:'no_changes_applied',outputFiles:[],stepResults:[],finalBytes:ctx.workingBytes,selectedPages:ctx.selectedPages,logs:[...resourceWarnings,'Configured recovery: source retained unchanged because its project dependencies cannot be transferred.']};
        sourceRecovery.push({name:'Original-editable-'+ctx.fileName.replace(/[^a-z0-9_.-]/gi,'_'),bytes:ctx.workingBytes});
        resourceWarnings.push('Configured visible recovery: original editable source retained separately.');
        runtimeContext.options.__writerFingerprint=undefined;
      }else{
        sourceBytes=prepared.bytes;sourceWriter=prepared.writer;if(sourceWriter?.project)runtimeContext.options.__writerFingerprint=sourceWriter.project.fingerprint;
      }
    }catch(error){
      if(isOperationCancelledError(error))return cancelledBeforeExecution(ctx,error);
      if(error instanceof MacroResourceLimitError)return failedBeforeExecution(ctx,error);
      // Inspection failure is advisory. Do not silently replace the original or
      // add another editable project to an uninspected host.
      resourceWarnings.push('Editable source inspection unavailable: '+String(error));
      if(runtimeContext.options.editableFallback==='skip')return {status:'success',success:true,outcome:'no_changes_applied',outputFiles:[],stepResults:[],finalBytes:ctx.workingBytes,selectedPages:ctx.selectedPages,logs:resourceWarnings};
      sourceRecovery.push({name:'Original-editable-'+ctx.fileName.replace(/[^a-z0-9_.-]/gi,'_'),bytes:ctx.workingBytes});
      runtimeContext.options.__writerFingerprint=undefined;
    }
  }
  if(hasWorkflowProject(sourceWriter?.project)){
    // The complete source is retained once before any page-local remapping.
    // No claim is made that linked engineering data can be reconstructed.
    try{const original=ctx.options?.__detachedSourceWriter?await materializeWorkflowWriterPdf(sourceBytes,sourceWriter,'skip'):{bytes:ctx.workingBytes,warnings:[]};sourceRecovery.push({name:'Original-project-'+ctx.fileName,bytes:original.bytes});resourceWarnings.push(...original.warnings);}
    catch(error){resourceWarnings.push('Full project recovery export unavailable; original source retained open: '+String(error));}
  }
  const state: MacroMutableState = {
    workingBytes: sourceBytes,
    writerState:sourceWriter,
    pageCount: ctx.pageCount,
    selectedPages: ctx.selectedPages ?? [],
    currentPage: ctx.currentPage ?? 1,
    pageLineage: initialMacroPageLineage(ctx.pageCount),
    lineageOrdinal: 0,
    templateVars: Object.assign(Object.create(null) as Record<string,string>,defaultVars,Object.fromEntries(workflowVariableEntries(recipe))),
    logs: resourceWarnings.map(warning => '[resource warning] ' + warning),
    outputFiles: sourceRecovery,
  };

  const stepResults: StepResult[] = [];
  const snapshot = beginMacroTransaction(state,progressive);
  let status: MacroExecutionStatus = 'success';
  let rolledBack = false;
  let recoveryFiles: MacroExecutionResult['outputFiles'] = [];

  try {
    let reservedThrough=-1;
    const requested=recipe.pdfDeferredGroupSize??8;
    const groupSize=Number.isFinite(requested)?Math.max(1,Math.floor(requested)):8;
    for (let index = 0; index < recipe.steps.length; index += 1) {
      const rawStep = recipe.steps[index];
      const step = templateVarEngine.expandRuntimeStep(rawStep, state.templateVars);
      // A bounded group has one real serialized checkpoint. On a normal
      // mutation error, replay its original steps from the accepted bytes.
      if(progressive&&mutation.mode!=='legacy'&&index>reservedThrough&&groupSize>1){
        const planned:{step:MacroStep;edit:NonNullable<ReturnType<typeof planDeferredPdfEdit>>}[]=[];
        const plannedState:MacroMutableState={...state,selectedPages:[...state.selectedPages],pageLineage:state.pageLineage?.map(entry=>({...entry}))};
        const limit=Math.min(recipe.steps.length,index+groupSize,index+budget.remainingSteps());
        for(let cursor=index;cursor<limit;cursor++){
          const next=templateVarEngine.expandRuntimeStep(recipe.steps[cursor],state.templateVars);
          const edit=planDeferredPdfEdit(next,runtimeContext,plannedState);
          if(!edit||!macroValidator.validate({id:'group',name:'Group edit',steps:[next]}).valid)break;
          // Pure navigation/lineage prediction; no PDF bytes are fabricated.
          const metadata=edit.metadata??[];
          advanceMacroPageLineage(plannedState,next,{status:'success',sideEffects:metadata});
          applyMacroSideEffects(metadata,plannedState);
          planned.push({step:next,edit});
        }
        const nativeEdits=planned.flatMap(item=>item.edit.operation?[item.edit.operation]:[]);
        if(planned.length>1&&nativeEdits.length>0){
          for(const item of planned)budget.beforeStep(item.step);
          reservedThrough=index+planned.length-1;
          onProgress?.({current:index+1,total:recipe.steps.length,currentOp:'PDF edit group ('+planned.length+' steps)'});
          let published=false;
          try{
            const bytes=await mutation.deferred(state.workingBytes,nativeEdits,runtimeContext);
            const actualCount=await mutation.count(bytes);
            if(actualCount!==plannedState.pageCount)throw Error('Deferred group page count did not match its execution plan.');
            const warnings=mutation.takeWarnings();
            const last=planned[planned.length-1];
            const result:StepResult={status:warnings.length?'warning':'success',message:last.edit.message+'; shared checkpoint. '+warnings.join(' '),sideEffects:[{type:'bytes_updated',bytes},...(last.edit.metadata??[])]};
            budget.afterStep(state,[{type:'bytes_updated',bytes}]);
            Object.assign(state,{workingBytes:bytes,pageCount:plannedState.pageCount,selectedPages:plannedState.selectedPages,currentPage:plannedState.currentPage,pageLineage:plannedState.pageLineage,lineageOrdinal:plannedState.lineageOrdinal});
            published=true;
            runtimeContext.options?.__onCommittedStep?.(state);
            for(const [offset,item] of planned.entries()){
              const record=offset===planned.length-1?{...result,effectsApplied:true}:{status:'success' as const,message:item.edit.message+'; committed in shared checkpoint.',sideEffects:item.edit.metadata??[],effectsApplied:true};
              stepResults.push(ctx.options?.compactStepResults?compactMacroStepResult(record):record);state.logs.push('[step '+(index+offset+1)+'/'+recipe.steps.length+'] '+item.step.op+': '+record.message);
            }
            index=reservedThrough;continue;
          }catch(error){
            if(published||isOperationCancelledError(error)||(error instanceof MacroResourceLimitError&&error.code!=='MACRO_WORKING_PDF_BYTES_EXCEEDED'))throw error;
            state.logs.push('[warning] Shared checkpoint not applied; replaying individual operations: '+String(error));
            state.logs.push(...mutation.takeWarnings());
          }
        }
      }
      onProgress?.({
        current: index + 1,
        total: recipe.steps.length,
        currentOp: step.op,
      });

      const result = await executeMacroStep(step, runtimeContext, state,index<=reservedThrough);
      stepResults.push(ctx.options?.compactStepResults?compactMacroStepResult(result):result);

      if (result.message) {
        state.logs.push(`[step ${index + 1}/${recipe.steps.length}] ${step.op}: ${result.message}`);
      }

      if (result.status === 'error') {
        if (progressive) continue;
        status = 'failed';
        if (ctx.options?.abortOnError !== false) {
          state.logs.push(buildMacroRollbackMessage(ctx, index, step.op, result.message));
          break;
        }
      }
    }
  } catch (unexpectedError) {
    acceptCheckpoints=false;
    if (progressive) {
      const checkpoint=latestCheckpoint??{bytes:state.workingBytes,outputs:state.outputFiles,writer:state.writerState};
      recoveryFiles = [...checkpoint.outputs];
      if (checkpoint.bytes !== sourceBytes||checkpoint.writer!==sourceWriter) {
        let bytes=checkpoint.bytes;
        try{const materialized=await materializeWorkflowWriterPdf(bytes,checkpoint.writer,runtimeContext.options?.editableFallback);bytes=materialized.bytes;state.logs.push(...materialized.warnings);}
        catch(error){state.logs.push('[recovery warning] '+String(error)+'; recovered native PDF only.');}
        recoveryFiles.push({name:'Recovered-'+ctx.fileName.replace(/[^a-z0-9_.-]/gi,'_'),bytes});
      }
    }
    rollbackMacroTransaction(state, snapshot);
    state.workingBytes=ctx.workingBytes;
    rolledBack = true;

    if (isOperationCancelledError(unexpectedError)) {
      status = 'cancelled';
      stepResults.push({ status: 'error', message: unexpectedError.message, sideEffects: [] });
      state.logs.push(`[cancelled] ${unexpectedError.message}`);
    } else if (unexpectedError instanceof MacroResourceLimitError) {
      status = unexpectedError.code === 'MACRO_EXECUTION_TIMEOUT' ? 'timed-out' : 'failed';
      stepResults.push({ status: 'error', message: unexpectedError.message, sideEffects: [] });
      state.logs.push(`[resource-limit:${unexpectedError.code}] ${unexpectedError.message}`);
    } else {
      state.logs.push('[warning] Unexpected execution interruption: '+String(unexpectedError));
      if(!progressive)throw unexpectedError;
      status='failed';
      stepResults.push({status:'error',message:String(unexpectedError),sideEffects:[]});
    }
  }

  acceptCheckpoints=false;
  if (status === 'failed' && ctx.options?.rollbackOnError !== false && !rolledBack) {
    rollbackMacroTransaction(state, snapshot);
    state.workingBytes=ctx.workingBytes;
    rolledBack = true;
    state.logs.push('[rollback] Macro failed — document restored to pre-run state');
  }

  if ((status === 'cancelled' || status === 'timed-out') && !rolledBack) {
    rollbackMacroTransaction(state, snapshot);
    rolledBack = true;
  }

  // A run with an adopted source but no mutation need not rewrite its host.
  if(status==='success'&&sourceWriter&&!ctx.options?.__detachedSourceWriter&&state.workingBytes===sourceBytes&&state.writerState===sourceWriter){
    state.workingBytes=ctx.workingBytes;state.writerState=undefined;
  }
  // Detached consumers share the real Writer PDF exporter; the live session
  // still commits staged objects to its editable store instead of flattening.
  let publicationWarning=false;
  let detachedPublished=false;
  const nativeRemainder=ctx.options?.__prepareLiveSplit&&sourceWriter&&state.writerState&&state.workingBytes!==sourceBytes?{bytes:state.workingBytes,elements:state.writerState.elements}:undefined;
  if(status==='success'&&ctx.options?.__detachedWriterPublication&&(state.writerState?.elements.length||hasWorkflowProject(state.writerState?.project))){
    try{
      const published=await materializeWorkflowWriterPdf(state.workingBytes,state.writerState,runtimeContext.options?.editableFallback);
      state.workingBytes=published.bytes;state.logs.push(...published.warnings);publicationWarning=published.warnings.length>0;detachedPublished=true;
    }catch(error){
      publicationWarning=true;state.logs.push('[publication warning] '+String(error)+' Native PDF retained; editable objects remain in the execution result.');
      if(sourceWriter){state.outputFiles.push({name:'Original-editable-'+ctx.fileName.replace(/[^a-z0-9_.-]/gi,'_'),bytes:ctx.workingBytes});state.logs.push('[recovery] Original editable source retained separately.');}
    }
  }
  const hasErrors = stepResults.some(step => step.status === 'error');
  const hasWarnings = publicationWarning || resourceWarnings.length > 0 || stepResults.some(step => step.status === 'warning');
  const hasUsableWork = state.workingBytes!==ctx.workingBytes||state.outputFiles.length>0||!!state.writerState?.elements.length||stepResults.some(step=>step.sideEffects.some(effect=>effect.type==='selection_changed'||effect.type==='current_page_changed'));
  const noChanges = state.workingBytes === ctx.workingBytes && !state.outputFiles.length && !state.writerState?.elements.length;
  if (progressive && status === 'success' && noChanges && (hasWarnings || hasErrors)) state.logs.push('[warning] No document changes were applied; original PDF remains available.');
  if (progressive && status === 'success' && hasErrors && !hasUsableWork) status = 'failed';
  if(recoveryFiles.length)state.logs.push('[recovered] '+recoveryFiles.length+' completed PDF output(s) retained separately; source restored.');
  return {
    status,
    success: status === 'success',
    ...(recoveryFiles.length?{recoveryOutcome:'recovered' as const}:{}),
    outcome: status !== 'success' ? 'not_completed' : noChanges && (hasErrors || hasWarnings || stepResults.every(step=>step.skipped)) ? 'no_changes_applied' : hasErrors ? 'partially_completed' : hasWarnings ? 'completed_with_warnings' : 'completed',
    outputFiles: recoveryFiles.length?recoveryFiles:state.outputFiles,
    stagedWriterState:status==='success'&&!detachedPublished&&state.writerState?.elements.length?state.writerState:undefined,
    preparedLiveSplit:status==='success'&&!hasWarnings&&!hasErrors&&nativeRemainder?nativeRemainder:undefined,
    stepResults,
    finalBytes: state.workingBytes,
    logs: state.logs,
    selectedPages: state.selectedPages,
    currentPage: state.currentPage,
    pageLineage: status === 'success' ? state.pageLineage : undefined,
    rolledBack,
    cancelled: status === 'cancelled',
    timedOut: status === 'timed-out',
  };
}
