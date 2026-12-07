import {publishWorkflowOutputs,recoverWorkflowPrimary} from './workflowRecovery';
import {hasWorkflowProject,type WorkflowProjectDependencies} from './workflowProjectDependencies';
import {useWriterV2Store} from '@/core/writer-v2/writerV2Store';
import type { MacroRecipe } from './types';
import type { MacroResourceLimits } from './resourceBudget';
import { executeMacroRecipe, type MacroExecutionResult } from './executor';
import { useSessionStore, getDocumentSessionGeneration } from '@/core/session/store';
import { useMacroOutputQueueStore } from './outputQueueStore';
import { isOperationCancelledError } from '@/core/cancellation/operationCancellation';
import { commandBus } from '@/core/commands/bus';
import { materializePdfCommand } from '@/core/commands/types';
import { sameMacroPreview, sameMacroSource, sameMacroNavigation, snapshotMacroPreview, type MacroPreviewIdentity } from './previewIdentity';
import { DocumentWorkflowQueue } from './documentWorkflowQueue';
import { reconcileWorkflowNavigation } from './workflowNavigation';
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

const workflowQueue = new DocumentWorkflowQueue();

function sessionQueueKey(session: ReturnType<typeof useSessionStore.getState>, generation: number): string {
  return JSON.stringify([generation, session.sourceId ?? session.documentKey]);
}

async function runMacroRecipeAgainstSessionNow(
  recipe: MacroRecipe,
  options?: SessionMacroRunOptions,
  captured?: ReturnType<typeof useSessionStore.getState>,
  capturedIdentity?: MacroPreviewIdentity,
  capturedWriter?: ReturnType<typeof useWriterV2Store.getState>,
  detachedSource=false,
) {
  const session = captured??useSessionStore.getState();

  if (!session.workingBytes || !session.fileName) {
    throw new Error('No active document in session');
  }

  const executionIdentity = capturedIdentity??snapshotMacroPreview(
    options?.expectedPreview?.recipeSignature ?? JSON.stringify(recipe),
    session,
  );
  const previewChanged=!!options?.expectedPreview&&!sameMacroPreview(options.expectedPreview,executionIdentity);
  if(previewChanged&&recipe.pageTargetRecovery!=='use-current-document'){
    return {status:'success',success:true,outcome:'no_changes_applied',stepResults:[{status:'warning',message:'Source or selection changed before capture. Original retained; select the intended source or configure current-document recovery.',sideEffects:[]}],outputFiles:[],finalBytes:session.workingBytes,logs:['[warning] Source changed before capture. No document changes were applied.'],selectedPages:session.selectedPages} satisfies MacroExecutionResult;
  }

  const dryRun = options?.dryRun === true || recipe.dryRun === true;
  const donorFiles = options?.donorFiles ?? {};
  const writerAtStart=capturedWriter??useWriterV2Store.getState();
  const splitRun=!dryRun&&analyzeMacroWorkflowRisk(recipe).destructiveOps.includes('split_pages');
  const liveOverlay=writerAtStart.documentMeta?.mode==='pdfOverlay'&&writerAtStart.currentDocumentFingerprint===session.documentKey;
  const containsExtract=(steps:MacroRecipe['steps']):boolean=>steps.some(step=>step.enabled!==false&&(step.op==='extract_pages'||(step.op==='conditional'&&(containsExtract(step.then)||containsExtract(step.else??[])))));
  const directSplit=recipe.steps.length===1&&recipe.steps[0].op==='split_pages'&&recipe.steps[0].enabled!==false;
  const capturedSplitGuard=directSplit&&splitRun&&!detachedSource&&!previewChanged?await (await import('./liveSplitPublication')).captureLiveSplitGuard(session,writerAtStart,executionIdentity):undefined;
  let project:WorkflowProjectDependencies|undefined;
  const captureWarnings:string[]=[];
  if(!dryRun&&session.documentKey&&(splitRun||containsExtract(recipe.steps))&&!detachedSource){
    const fingerprint=session.documentKey;
    const [{useOcrStore},{createOcrProjectPayloadFromStore},{captureEngineeringData},v3]=await Promise.all([import('@/core/ocr/ocrStore'),import('@/core/ocr/ocrHydrationBridge'),import('@/core/engineering-workspace/store'),import('@/core/engineering-v3/sharedProject')]);
    // Imports yield to the UI. Do not read singleton project stores belonging
    // to a different document if the user switched in the meantime.
    if(sameMacroSource(executionIdentity,snapshotMacroPreview(executionIdentity.recipeSignature,useSessionStore.getState()))){
      const ocr=useOcrStore.getState();
      project={fingerprint,ocrProject:ocr.documentFingerprint===fingerprint&&(ocr.result||ocr.regions.length||ocr.corrections.length)?createOcrProjectPayloadFromStore({store:ocr,documentFingerprint:fingerprint}):undefined,engineering:captureEngineeringData(session.workingBytes)};
      try{project.engineeringV3=await v3.captureEngineeringProject(fingerprint,session.activeRevisionId??fingerprint);}catch(error){captureWarnings.push('Canvas V3 snapshot unavailable; live project retained: '+String(error));}
    }else captureWarnings.push('Active source changed during project capture; no unrelated OCR/engineering data was imported.');
  }
  const detachedLiveExtract=!dryRun&&(liveOverlay&&writerAtStart.elements.length>0||hasWorkflowProject(project))&&containsExtract(recipe.steps);
  if(detachedSource)captureWarnings.push('The queued workflow source is no longer active. Processing its captured PDF independently; uncaptured live OCR/engineering state is not included.');
  const detachedRun=splitRun||detachedLiveExtract||detachedSource;
  const supportedSplitOverlay=detachedRun&&(liveOverlay&&writerAtStart.elements.length>0||hasWorkflowProject(project))&&!writerAtStart.elements.some(element=>element.flowToPages);
  // Capture only the compatible live Split ownership set; all other cases
  // retain the existing detached-output recovery path.
  const liveSplitGuard=capturedSplitGuard&&supportedSplitOverlay&&!project?.engineeringV3&&!project?.ocrProject?.writerInsertionQueue.candidates.length&&!captureWarnings.length?capturedSplitGuard:undefined;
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
        compactStepResults:true,
        resourceLimits: options?.resourceLimits,
        __detachedWriterPublication:detachedRun,
        __prepareLiveSplit:!!liveSplitGuard&&liveOverlay&&writerAtStart.elements.some(element=>element.pdfFlowSlots!==undefined)&&!hasWorkflowProject(project),
        __detachedSourceWriter:supportedSplitOverlay?{elements:liveOverlay?writerAtStart.elements.map(element=>({...element,pageId:undefined})):[],assets:liveOverlay?writerAtStart.assetRecords:[],project}:undefined,
        __writerFingerprint: !dryRun&&(!detachedRun||supportedSplitOverlay)&&writerAtStart.documentMeta?.mode!=='blankDocument'?session.documentKey??undefined:undefined,
      },
    },
  );

  const provenance={sourceKind:'macro' as const,sourceDocumentKey:session.documentKey??undefined,sourceRecipeId:recipe.id};
  const recoverCopy = async (message: string, cancelled=false): Promise<MacroExecutionResult> => {
    const recovery=await recoverWorkflowPrimary(result,session.fileName??'workflow.pdf',recipe.editableFallback);
    const custody=await publishWorkflowOutputs(recovery.files,provenance);
    return {...result,status:cancelled?'cancelled':'failed',cancelled,success:false,outcome:'not_completed',recoveryOutcome:'recovered',rolledBack:true,outputFiles:recovery.files,logs:[...result.logs,'[recovered-copy] '+message,...recovery.warnings,...custody.warnings]};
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
  if(!dryRun && executionSucceeded && detachedRun) {
    if(liveSplitGuard&&session.documentKey&&result.outcome==='completed'&&result.outputFiles.length===1&&result.pageLineage?.length){
      const {publishLiveSplit}=await import('./liveSplitPublication');
      const published=await publishLiveSplit({session,recipe,result,guard:liveSplitGuard,signal:options?.abortSignal});
      if(published)return published;
    }
    const extractionOnly=!splitRun&&recipe.steps.every(step=>step.enabled===false||['extract_pages','select_pages','apply_template_vars'].includes(step.op));
    const outputs=[...(extractionOnly?[]:[{name:'Workflow-'+(session.fileName??'document.pdf'),bytes:result.finalBytes}]),...result.outputFiles];
    const custody=await useMacroOutputQueueStore.getState().enqueueDurableOutputs(outputs,{sourceKind:'macro',sourceDocumentKey:session.documentKey??undefined,sourceRecipeId:recipe.id});
    return {...result,preparedLiveSplit:undefined,outputFiles:outputs,outcome:result.outcome==='partially_completed'?'partially_completed':'completed_with_warnings',publicationMode:'separate_outputs' as const,logs:[...result.logs,...captureWarnings,detachedSource?'[output] Captured-source workflow completed as separate outputs; active document unchanged. Save queued PDFs.':'[output] Editable extraction/Split completed as separate outputs; original unchanged. Save queued PDFs.',...(liveOverlay&&writerAtStart.elements.length&&!supportedSplitOverlay?['[warning] Existing flowing Writer objects remain in the open source; detached outputs do not include that live flow model.']:[]),...(custody.warning?[custody.warning]:[])]};
  }
  if (!dryRun && executionSucceeded && result.stepResults.length > 0 && result.stepResults.every(step=>step.skipped||step.status==='warning') && result.finalBytes===session.workingBytes && !result.outputFiles.length && result.stepResults.every(step=>!step.sideEffects.some(effect=>effect.type!=='log'))) {
    return {...result,outcome:'no_changes_applied' as const,logs:result.logs.some(message=>message.includes('No document changes were applied'))?result.logs:[...result.logs,'[warning] No document changes were applied.']};
  }
  if (!dryRun && executionSucceeded) {
    // Actual revision conflicts retain both versions. Mere navigation must
    // not invalidate a completed mutation: map latest user intent by lineage.
    const liveSession=useSessionStore.getState();
    const liveIdentity=snapshotMacroPreview(executionIdentity.recipeSignature,liveSession);
    if (previewChanged || (liveOverlay&&(useWriterV2Store.getState().elements!==writerAtStart.elements||useWriterV2Store.getState().assetRecords!==writerAtStart.assetRecords)) || !sameMacroSource(executionIdentity,liveIdentity)) {
      return recoverCopy('Document revision or editable content changed; completed workflow retained as a separate copy.');
    }
    const navigationChanged=!sameMacroNavigation(executionIdentity,liveIdentity);
    const navigation=navigationChanged&&result.pageLineage?.length
      ? reconcileWorkflowNavigation(result.pageLineage,liveSession.selectedPages,liveSession.viewState.currentPage)
      : {selectedPages:result.selectedPages,currentPage:result.currentPage};
    if (options?.abortSignal?.aborted) {
      return recoverCopy('Cancelled before commit; completed PDF retained separately.',true);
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
            nextPageCount: result.pageLineage?.length ?? result.stepResults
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
            selectedPages: navigation.selectedPages,
            nextCurrentPage: navigation.currentPage,
            pageLineage: result.pageLineage,
            macroWriterElements:result.stagedWriterState?.elements,
          },
        },
        'macro-runner',
        documentKey,
      ),
      resources: {
        ...(result.stagedWriterState?.assets?.length?{macroWriterAssets:result.stagedWriterState.assets}:{}),
        binaries: {
          [binaryResourceId]: result.finalBytes,
        },
      },
      signal: options?.abortSignal,
    }).catch((error:unknown)=>({exception:error} as const));
    if('exception' in commitResult)return recoverCopy('Command publication interrupted: '+String(commitResult.exception),!!options?.abortSignal?.aborted||isOperationCancelledError(commitResult.exception));

    if (commitResult.outcome === 'recovered' && result.stagedWriterState) return recoverCopy('Editable object commit recovered separately. '+commitResult.message);
    if (commitResult.outcome === 'recovered' && commitResult.artifacts?.length) {
      const recovered = commitResult.artifacts.filter(item => item.kind === 'pdf')
        .map(item => ({ name: item.name, bytes: item.bytes }));
      const outputFiles = [...result.outputFiles, ...recovered];
      // Recovery artifacts are explicitly queued, never automatically downloaded.
      // Even when saveOutputs is false, do not discard a completed recovery copy.
      const custody=await publishWorkflowOutputs(outputFiles,provenance);
      return { ...result, status: 'failed', success: false, rolledBack: true, recoveryOutcome: 'recovered',
        outputFiles, logs: [...result.logs, '[recovered-copy] ' + commitResult.message,...custody.warnings] } satisfies MacroExecutionResult;
    }
    if (!commitResult.success) {
      if (commitResult.error?.code === 'CANCELLED') {
        return recoverCopy('Cancelled before commit; completed PDF retained separately.',true);
      }
      return recoverCopy(commitResult.error?.message ?? commitResult.message);
    }
  }

  if (!dryRun && options?.saveOutputs && executionSucceeded && result.outputFiles.length > 0) {
    // External filesystem/download writes are not transactional with the
    // document commit. Keep every output recoverable in the shared UI queue
    // instead of starting silent downloads that can fail after commit.
    const custody=await publishWorkflowOutputs(result.outputFiles,provenance);
    if(custody.warnings.length)return {...result,outcome:result.outcome==='partially_completed'?'partially_completed':'completed_with_warnings',logs:[...result.logs,...custody.warnings]} satisfies MacroExecutionResult;
  }

  return result;
}

export async function runMacroRecipeAgainstSession(
  recipe: MacroRecipe,
  options?: SessionMacroRunOptions,
) {
  const captured=useSessionStore.getState();
  const capturedWriter=useWriterV2Store.getState();
  const recipeSnapshot=JSON.parse(JSON.stringify(recipe)) as MacroRecipe;
  const signature=options?.expectedPreview?.recipeSignature??JSON.stringify(recipeSnapshot);
  const identity=snapshotMacroPreview(signature,captured);
  const key=sessionQueueKey(captured,identity.sessionGeneration);
  return workflowQueue.run(key,()=>{
    const current=useSessionStore.getState();
    const sameSession=sessionQueueKey(current,getDocumentSessionGeneration())===key;
    // Queued runs on the same session retain the established sequential
    // semantics. A document switch must never retarget an earlier request.
    if(sameSession&&!options?.expectedPreview)return runMacroRecipeAgainstSessionNow(recipeSnapshot,options);
    return runMacroRecipeAgainstSessionNow(recipeSnapshot,options,captured,identity,capturedWriter,!sameSession);
  });
}
