import {v4 as uuidv4} from 'uuid';
import type {WriterElementV2} from '@/core/writer-v2/types';
import type {WriterAssetRecordV2} from '@/core/writer-v2/persistence/indexedDbWriterStore';
import type {MacroPageLineageEntry} from './pageLineage';
import type {MacroStep} from './types';
import type {MacroMutableState} from './registry';
import {hasWorkflowProject,remapWorkflowProject,mergeWorkflowProjects,type WorkflowProjectDependencies} from './workflowProjectDependencies';
import {workflowElementAssetIds} from './resources/writerAssetReferences';

export interface WorkflowWriterState {
  elements:WriterElementV2[];
  project?:WorkflowProjectDependencies;
  assets?:WriterAssetRecordV2[];
  fallback?:{sourceBytes:Uint8Array;bytes:Uint8Array};
}
/** Native additive operations retain the normal Writer-over-PDF layer order.
 * Conditional children choose their own transition; geometry/content-reading
 * operations use the configured recovery policy only when an overlay exists. */
export function canCarryWorkflowWriter(step:MacroStep):boolean{
  if(step.enabled===false)return true;
  switch(step.op){
    case 'conditional':return true;
    // Detached non-flow overlays retain PDF-space coordinates; live staged
    // objects follow the same display remapping as the canonical page command.
    case 'rotate_pages':return true;
    case 'place_table':case 'place_rich_textbox':return true;
    case 'draw_text_on_pages':case 'inject_rich_text':case 'header_footer_text':case 'insert_image':case 'adjust_image':case 'place_professional_callout':case 'replace_annotation_properties':return true;
    case 'select_pages':case 'apply_template_vars':case 'merge_files':case 'insert_pdf':
    case 'replace_page':case 'insert_blank_page':case 'add_content_page':case 'add_image_header_page':
    case 'remove_pages':case 'duplicate_pages':case 'reorder_pages':case 'extract_pages':case 'split_pages':return true;
    default:return false;
  }
}
/** Detect a selection that separates a source story from its continuation regions. */
export function workflowFlowCrossesSelection(elements:readonly WriterElementV2[],indices:readonly number[]):boolean{
  const selected=new Set(indices);
  return elements.some(element=>{
    const pages=[element.pageIndex,...(element.pdfFlowSlots??[]).map(slot=>slot.pageIndex).filter(index=>index>=0)];
    return pages.some(index=>selected.has(index))&&pages.some(index=>!selected.has(index));
  });
}
/** Preserve positional bindings only within an explicitly mapped page occurrence. */
export function rebaseWorkflowFlow(element:WriterElementV2,indexFor:(index:number)=>number|undefined,copy=false):Partial<WriterElementV2>{
  if(copy)return {pdfFlowSlots:undefined,pdfFlowBasis:undefined};
  return {pdfFlowSlots:element.pdfFlowSlots?.map(slot=>{
    const index=indexFor(slot.pageIndex);
    return {...slot,pageIndex:index??-1,pageId:index===undefined?'':`workflow-page-${index}`,rect:{...slot.rect},basis:{...slot.basis}};
  })};
}
/** Remap newly created objects by the exact page occurrence that owns them.
 * A copy of a copy must inherit objects added to that copy, not the original. */
export function remapWorkflowWriterState(
  writer:WorkflowWriterState,before:readonly MacroPageLineageEntry[],after:readonly MacroPageLineageEntry[],
):WorkflowWriterState{
  if(before.length===after.length&&before.every((entry,i)=>entry.instanceId===after[i].instanceId))return writer;
  const byOwner=new Map<string,WriterElementV2[]>();
  for(const element of writer.elements){
    const owner=before[element.pageIndex]?.instanceId;
    if(!owner)throw Error('Staged Writer object lost its page occurrence.');
    const group=byOwner.get(owner)??[];group.push(element);byOwner.set(owner,group);
  }
  const elements:WriterElementV2[]=[];
  const indexByInstance=new Map(after.map((page,index)=>[page.instanceId,index]));
  for(const [index,page] of after.entries()){
    const existing=byOwner.get(page.instanceId);
    const copies=existing??(page.copiedFromInstanceId?byOwner.get(page.copiedFromInstanceId):undefined);
    for(const element of copies??[])elements.push({...element,...rebaseWorkflowFlow(element,old=>{const owner=before[old];return owner?indexByInstance.get(owner.instanceId):undefined;},!existing),id:existing?element.id:uuidv4(),pageIndex:index,pageId:undefined,rect:{...element.rect}});
  }
  const project=remapWorkflowProject(writer.project,old=>{const owner=before[old];return owner?indexByInstance.get(owner.instanceId):undefined;});
  return {elements,project,assets:workflowWriterAssetsForElements(writer.assets,elements)};
}
/** Keep only assets referenced by the resulting page occurrences. */
export function workflowWriterAssetsForElements(assets:readonly WriterAssetRecordV2[]|undefined,elements:readonly WriterElementV2[]):WriterAssetRecordV2[]|undefined{
  if(!assets?.length)return undefined;
  const ids=new Set(elements.flatMap(element=>workflowElementAssetIds(element,assets)));
  return assets.filter(asset=>ids.has(asset.id));
}
export function appendWorkflowWriter(state:MacroMutableState,elements:WriterElementV2[],fallbackBytes?:Uint8Array,assets?:WriterAssetRecordV2[],project?:WorkflowProjectDependencies):void{
  for(const element of elements)if(!state.pageLineage?.[element.pageIndex])throw Error('Writer object target page is missing.');
  const previous=state.writerState?.elements??[];
  const offset=previous.reduce((max,element)=>Math.max(max,element.style.zIndex),0);
  const additions=elements.map((element,index)=>({...element,pageId:undefined,style:{...element.style,zIndex:offset+index+1}}));
  const ownedAssets=[...(state.writerState?.assets??[]),...(assets??[])];
  state.writerState={elements:[...previous,...additions],project:mergeWorkflowProjects(state.writerState?.project,project),assets:ownedAssets.length?ownedAssets:undefined,fallback:previous.length||!fallbackBytes?undefined:{sourceBytes:state.workingBytes,bytes:fallbackBytes}};
}
/** Rebase objects onto the extracted page order, independent of the source state. */
export function selectWorkflowWriterPages(writer:WorkflowWriterState|undefined,zeroBasedPages:readonly number[],sourcePageCount?:number):WorkflowWriterState|undefined {
  if(!writer||(!writer.elements.length&&!hasWorkflowProject(writer.project)))return undefined;
  const indexByPage=new Map(zeroBasedPages.map((page,index)=>[page,index]));
  const byPage=new Map<number,WriterElementV2[]>();
  for(const element of writer.elements){const group=byPage.get(element.pageIndex)??[];group.push(element);byPage.set(element.pageIndex,group);}
  const elements=zeroBasedPages.flatMap((pageIndex,index)=>(byPage.get(pageIndex)??[]).map(element=>({...element,...rebaseWorkflowFlow(element,old=>indexByPage.get(old)),id:uuidv4(),pageIndex:index,pageId:undefined,rect:{...element.rect}})));
  const project=remapWorkflowProject(writer.project,old=>indexByPage.get(old),sourcePageCount===zeroBasedPages.length&&zeroBasedPages.every((page,index)=>page===index));
  return elements.length||hasWorkflowProject(project)||project?.warnings?.length?{elements,project,assets:workflowWriterAssetsForElements(writer.assets,elements)}:undefined;
}
/** Move only dependency metadata through the worker; asset blobs remain in
 * the existing Writer export pipeline. */
export async function selectWorkflowWriterPagesAsync(writer:WorkflowWriterState|undefined,pages:readonly number[],count:number,ctx:import('./types').MacroExecutionContext){
  const runtime=ctx.options?.__dependencies;
  if(!runtime||!writer?.project)return selectWorkflowWriterPages(writer,pages,count);
  const project=await runtime.remap(writer.project,pages.map((page,index)=>[page,index]),ctx.options?.abortSignal,count===pages.length&&pages.every((page,index)=>page===index));
  const selected=selectWorkflowWriterPages({...writer,project:undefined},pages,count);
  return selected||hasWorkflowProject(project)||project?.warnings?.length?{elements:selected?.elements??[],assets:selected?.assets,project}:undefined;
}
export async function materializeWorkflowWriterPdf(bytes:Uint8Array,writer?:WorkflowWriterState,fallbackPolicy:import('./types').MacroRecipe['editableFallback']='visible'):Promise<{bytes:Uint8Array;warnings:string[]}>{
  if(!writer||(!writer.elements.length&&!hasWorkflowProject(writer.project)))return {bytes,warnings:writer?.project?.warnings??[]};
  try{
    const {exportRoundTripWriterPdf}=await import('@/core/writer-v2/export/roundTripPdfExport');
    const result=await exportRoundTripWriterPdf({pdfBytes:bytes,elements:writer.elements,assets:writer.assets,documentFingerprint:writer.project?.fingerprint??writer.elements[0].documentFingerprint,ocrProject:writer.project?.ocrProject,engineering:writer.project?.engineering,engineeringV3:writer.project?.engineeringV3});
    return {bytes:result.bytes,warnings:[...(writer.project?.warnings??[]),...(result.warnings??[])]};
  }catch(error){
    const warnings=['Editable Writer recovery export unavailable: '+String(error)];
    if(fallbackPolicy==='skip')throw Error(warnings.join(' ')+' Visible fallback disabled by workflow configuration.');
    try{
      const {exportFlattenedWriterPdf}=await import('@/core/writer-v2/export/flattenedPdfExport');
      const result=await exportFlattenedWriterPdf({pdfBytes:bytes,elements:writer.elements,assets:writer.assets});
      return {bytes:result.bytes,warnings:[...warnings,...(result.warnings??[]),'Recovered visible PDF content without editable overlay.']};
    }catch(fallbackError){
      if(writer.fallback?.sourceBytes===bytes)return {bytes:writer.fallback.bytes,warnings:[...warnings,'Recovered original vector table fallback.']};
      throw Error(warnings.join(' ')+' Visible recovery export also failed: '+String(fallbackError));
    }
  }
}

/** Preserve an editable PDF before an operation requiring visible content.
 * The flattened copy deliberately has no embedded stale Writer attachment. */
export async function prepareWorkflowWriterVisibleTransition(bytes:Uint8Array,writer:WorkflowWriterState){
  const editable=await materializeWorkflowWriterPdf(bytes,writer,'skip');
  const {exportFlattenedWriterPdf}=await import('@/core/writer-v2/export/flattenedPdfExport');
  const visible=await exportFlattenedWriterPdf({pdfBytes:bytes,elements:writer.elements,assets:writer.assets});
  return {editableBytes:editable.bytes,visibleBytes:visible.bytes,warnings:visible.warnings??[]};
}

/** Open a previously exported editable PDF as its original backing document,
 * not as the already painted host. Preserve asset IDs (including IDs referenced
 * inside rich editor state) when adopting a single source project. */
export async function prepareDetachedWorkflowSource(bytes:Uint8Array,pageCount:number,fingerprint:string,signal?:AbortSignal):Promise<{bytes:Uint8Array;writer?:WorkflowWriterState;warnings:string[];unsupported?:boolean}>{
  if(bytes.byteLength<5||new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-')return {bytes,warnings:[]};
  const {readDetachedEmbeddedWriterProject}=await import('@/core/writer-v2/export/projectImportController');
  const project=await readDetachedEmbeddedWriterProject(bytes,signal);
  if(!project||(!project.elements.length&&!project.ocrProject&&!project.engineeringProject&&!project.engineeringV3))return {bytes,warnings:[]};
  if(project.originalPdfPageCount!==pageCount||project.documentMeta?.mode==='blankDocument'||project.elements.some(element=>element.flowToPages)){
    return {bytes,warnings:[...project.warnings,'Source contains blank-document flow or project-level dependencies not yet transferable as a detached overlay.'],unsupported:true};
  }
  const elements=project.elements.map(element=>({...element,...rebaseWorkflowFlow(element,index=>index>=0&&index<pageCount?index:undefined),documentFingerprint:fingerprint,pageId:undefined}));
  const assets=project.assets.map(asset=>({...asset,documentFingerprint:fingerprint}));
  const dependencies:WorkflowProjectDependencies={fingerprint,ocrProject:project.ocrProject,engineering:project.engineeringProject?{objects:project.engineeringProject.objects,calibrations:project.engineeringProject.calibrations,regions:project.engineeringProject.regions,recognitionGroups:project.engineeringProject.recognitionGroups}:undefined,engineeringV3:project.engineeringV3};
  // Keep the imported project identity until publication; the normal project
  // importer rebinds it to the reopened document identity.
  if(project.ocrProject||project.engineeringV3){const identity=project.ocrProject?.manifest.documentFingerprint??project.engineeringV3?.documentId??fingerprint;dependencies.fingerprint=identity;for(const element of elements)element.documentFingerprint=identity;for(const asset of assets)asset.documentFingerprint=identity;}
  return {bytes:project.originalPdfBytes,writer:{elements,assets,project:dependencies},warnings:project.warnings};
}
