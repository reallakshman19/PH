import {useSessionStore} from '@/core/session/store';
import {useWriterV2Store} from '@/core/writer-v2/writerV2Store';
import {commandBus} from '@/core/commands/bus';
import {materializePdfCommand} from '@/core/commands/types';
import {useMacroOutputQueueStore} from './outputQueueStore';
import {sameMacroSource,snapshotMacroPreview,type MacroPreviewIdentity} from './previewIdentity';
import {workflowFlowCrossesSelection} from './workflowWriterState';
import type {MacroRecipe} from './types';
import type {MacroExecutionResult} from './executor';

type Session=ReturnType<typeof useSessionStore.getState>;
type Writer=ReturnType<typeof useWriterV2Store.getState>;
type SplitGuard={assertCurrent:()=>void;canRemove:(indices:readonly number[],preparedFlow?:boolean)=>boolean};

/** This is a compatibility decision, not a workflow admission check. A complex
 * source continues through the detached split/export path. */
export async function captureLiveSplitGuard(session:Session,writer:Writer,identity:MacroPreviewIdentity):Promise<SplitGuard|undefined>{
  if(!session.documentKey||!session.workingBytes||session.isEncryptedSource)return undefined;
  const [{useAnnotationStore},{useCalloutStore},{useAcroFormStore},{useOcrStore},{useEngineeringStore,engineeringDataStale,captureEngineeringData},{engineeringSessions}]=await Promise.all([
    import('@/core/annotations/store'),import('@/core/callout/store'),import('@/core/pdf-forms/store'),
    import('@/core/ocr/ocrStore'),import('@/core/engineering-workspace/store'),import('@/core/engineering-v3/sharedProject'),
  ]);
  const key=session.documentKey;
  const annotation=useAnnotationStore.getState(),callouts=useCalloutStore.getState(),form=useAcroFormStore.getState(),ocr=useOcrStore.getState(),engineering=useEngineeringStore.getState();
  if(annotation.nativeDeletionTombstones.length||callouts.elements.length||form.dirtyFieldNames.length||((ocr.result||ocr.regions.length||ocr.corrections.length)&&ocr.documentFingerprint!==key)||engineeringDataStale(session.workingBytes)||engineeringSessions(key).size)return undefined;
  const engineeringData=captureEngineeringData(session.workingBytes);
  const assertCurrent=()=>{
    const live=useWriterV2Store.getState(),a=useAnnotationStore.getState(),o=useOcrStore.getState();
    if(!sameMacroSource(identity,snapshotMacroPreview(identity.recipeSignature,useSessionStore.getState()))
      ||live.elements!==writer.elements||live.assetRecords!==writer.assetRecords||live.currentDocumentFingerprint!==writer.currentDocumentFingerprint
      ||a.annotations!==annotation.annotations||a.nativeDeletionTombstones!==annotation.nativeDeletionTombstones
      ||useCalloutStore.getState().elements!==callouts.elements||useAcroFormStore.getState().values!==form.values
      ||o.result!==ocr.result||o.regions!==ocr.regions||o.corrections!==ocr.corrections
      ||useEngineeringStore.getState().current!==engineering.current||engineeringSessions(key).size)
      throw Error('Live document or editable dependencies changed during Split.');
  };
  try{assertCurrent();}catch{return undefined;}
  return {assertCurrent,canRemove:(indices,preparedFlow)=>{
    const selected=new Set(indices);
    if((!preparedFlow&&workflowFlowCrossesSelection(writer.elements,indices))||annotation.annotations.some(item=>selected.has(item.pageNumber-1)))return false;
    const regions=new Map(engineeringData?.regions?.map(region=>[region.id,region.pageNumber-1]));
    // A recognition group spanning both outputs cannot be separated without
    // losing its cross-region coordinate transform. Keep both editable files.
    return !(engineeringData?.recognitionGroups??[]).some(group=>{
      const members=[...group.primaryRegionIds,...group.relatedRegions.map(item=>item.regionId)].map(id=>regions.get(id));
      return members.some(index=>index===undefined)||members.some(index=>selected.has(index!))&&members.some(index=>!selected.has(index!));
    });
  }};
}

/** Durable custody precedes deletion; on a conflict the already computed
 * editable remainder is queued as a separate file. No UI lock or picker. */
export async function publishLiveSplit(input:{session:Session;recipe:MacroRecipe;result:MacroExecutionResult;guard:SplitGuard;signal?:AbortSignal}):Promise<MacroExecutionResult|undefined>{
  const {session,recipe,result,guard,signal}=input;
  const key=session.documentKey,source=session.workingBytes,lineage=result.pageLineage;
  if(!key||!source||!lineage?.length||lineage.length>=session.pageCount||result.outputFiles.length!==1)return undefined;
  const surviving=new Set(lineage.map(page=>page.sourceIndex));
  if(surviving.has(null)||surviving.size!==lineage.length||lineage.some((page,index)=>page.sourceIndex!==null&&(page.sourceIndex<0||page.sourceIndex>=session.pageCount||(index>0&&page.sourceIndex<=(lineage[index-1].sourceIndex??-1)))))return undefined;
  const removed=Array.from({length:session.pageCount},(_,index)=>index).filter(index=>!surviving.has(index));
  const prepared=result.preparedLiveSplit;
  if(!guard.canRemove(removed,!!prepared))return undefined;
  const queue=useMacroOutputQueueStore.getState();
  const provenance={sourceKind:'macro' as const,sourceDocumentKey:key,sourceRecipeId:recipe.id};
  const custody=await queue.enqueueDurableOutputs(result.outputFiles,provenance);
  let reason=custody.warning;
  if(!reason){
    try{
      guard.assertCurrent();
      if(signal?.aborted)throw Error('Split cancelled before live publication.');
      // APPLY_WORKING_COPY is already a recovery-complete journal boundary.
      // Reuse the computed native remainder, not the painted round-trip PDF.
      const commit=prepared?await commandBus.execute({
        workingBytes:source,command:materializePdfCommand({type:'APPLY_WORKING_COPY',payload:{binaryResourceId:'live-split-remainder',pageLineage:lineage,nextPageCount:lineage.length,reason:'Split pages',selectedPages:result.selectedPages,nextCurrentPage:result.currentPage}},'macro-runner',key),
        resources:{binaries:{'live-split-remainder':prepared.bytes}},preparedSplitWriterElements:prepared.elements,
        signal,assertPreparedOutputSource:guard.assertCurrent,
      }):await commandBus.execute({workingBytes:source,command:materializePdfCommand({type:'DELETE_PAGES',payload:{pageIndices:removed}},'macro-runner',key),signal,assertPreparedOutputSource:guard.assertCurrent});
      if(commit.success&&commit.mutated&&commit.nextBytes){
        const live=useSessionStore.getState();
        return {...result,finalBytes:commit.nextBytes,preparedLiveSplit:undefined,stagedWriterState:undefined,selectedPages:live.selectedPages,currentPage:live.viewState.currentPage,
          logs:[...result.logs,'[output] Extracted editable PDF durably retained; source pages removed through the document transaction.',...(commit.warnings??[])]};
      }
      reason=commit.message??'Live page removal did not complete.';
    }catch(error){reason=String(error);}
  }
  const remainder={name:'Workflow-'+(session.fileName??'document.pdf'),bytes:result.finalBytes};
  const recovery=await queue.enqueueDurableOutputs([remainder],provenance);
  return {...result,finalBytes:source,preparedLiveSplit:undefined,outputFiles:[remainder,...result.outputFiles],selectedPages:session.selectedPages,currentPage:session.viewState.currentPage,stagedWriterState:undefined,pageLineage:undefined,publicationMode:'separate_outputs',outcome:'completed_with_warnings',
    logs:[...result.logs,'[output] Split results retained separately; original source unchanged.',...(reason?[reason]:[]),...(recovery.warning?[recovery.warning]:[])]};
}
