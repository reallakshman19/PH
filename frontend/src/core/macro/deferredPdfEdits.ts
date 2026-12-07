import type {MacroExecutionContext,MacroStep} from './types';
import type {MacroMutableState,SideEffect} from './registry';
import type {WorkflowPdfOperation,DeferredPdfEdit} from './workers/calloutWriteProtocol';
import {parseDataImageSource} from './resources/imageSource';
import {resolvePageSelector,toZeroBasedPageIndices,resolveInsertIndex,remapSelectionAfterRemoval,remapSelectionAfterDuplication,remapSelectionAfterReorder,remapCurrentAfterRemoval,remapCurrentAfterDuplication,remapCurrentAfterReorder} from './steps/page-ops';

type TextStep=Extract<MacroStep,{op:'draw_text_on_pages'}>;
export function nativeTextOptions(step:TextStep,pages:number[],ctx:MacroExecutionContext):Extract<WorkflowPdfOperation,{kind:'text'}>['options']{
  return {pages:toZeroBasedPageIndices(pages),text:step.text,x:step.x,y:step.y,fontSize:step.fontSize,
    color:step.color??'#111827',opacity:step.opacity??0.95,align:step.align??'left',rotation:step.rotation,
    fileName:ctx.fileName,now:ctx.now??new Date(),enablePageNumberToken:step.pageNumberToken??true,
    enableFileNameToken:step.fileNameToken??false,enableDateToken:step.dateToken??false};
}
/** Only operations independent of intermediate bytes, page count, selection,
 * and staged Writer geometry can share a checkpoint. Other steps are barriers. */
export function planDeferredPdfEdit(step:MacroStep,ctx:MacroExecutionContext,state:MacroMutableState):{operation?:DeferredPdfEdit;message:string;metadata?:SideEffect[]}|undefined{
  if(step.enabled===false||state.writerState?.elements.length||state.writerState?.project||state.pageTargetsUncertain||state.selectionUncertain)return;
  const current=state.currentPage??ctx.currentPage??1;
  // Selection changes are pure navigation and can share a native checkpoint
  // with subsequent edits without forcing a PDF byte materialization.
  if(step.op==='select_pages'){
    const selectedPages=resolvePageSelector(step.selector,{pageCount:state.pageCount,selectedPages:state.selectedPages,currentPage:current});
    return {message:'Selected '+selectedPages.length+' page(s)',metadata:[{type:'selection_changed',selectedPages}]};
  }
  const navigation=(selectedPages:number[],currentPage:number,newCount?:number):SideEffect[]=>[...(newCount===undefined?[]:[{type:'page_count_changed' as const,newCount}]),{type:'selection_changed',selectedPages},{type:'current_page_changed',currentPage}];
  if(step.op==='reorder_pages'){
    if(step.order.length!==state.pageCount||new Set(step.order).size!==state.pageCount||step.order.some(page=>!Number.isInteger(page)||page<1||page>state.pageCount))return;
    return {operation:{kind:'reorder',order:step.order.map(page=>page-1)},message:'Reordered pages',metadata:navigation(remapSelectionAfterReorder(state.selectedPages,step.order),remapCurrentAfterReorder(current,step.order))};
  }
  if(step.op==='insert_blank_page'){
    const size=typeof step.size==='object'?{width:Math.max(1,step.size.width),height:Math.max(1,step.size.height)}:step.size==='a4'?{width:595,height:842}:step.size==='letter'?{width:612,height:792}:undefined;
    if(!size)return; // reference-page geometry requires actual bytes
    const count=Math.max(1,Math.floor(step.count??1));if(!Number.isFinite(count))return;
    const indices:number[]=[];let pageCount=state.pageCount,selectedPages=[...state.selectedPages],currentPage=current;
    for(let index=0;index<count;index++){const at=resolveInsertIndex(step.position,pageCount,currentPage);indices.push(at);selectedPages=selectedPages.map(page=>page>at?page+1:page);if(currentPage>at)currentPage++;pageCount++;}
    return {operation:{kind:'insert-blank',indices,size},message:'Inserted '+count+' blank page(s)',metadata:navigation(selectedPages,currentPage,pageCount)};
  }
  if(step.op!=='rotate_pages'&&step.op!=='draw_text_on_pages'&&step.op!=='insert_image'&&step.op!=='remove_pages'&&step.op!=='duplicate_pages')return;
  const pages=resolvePageSelector(step.selector,{pageCount:state.pageCount,selectedPages:state.selectedPages,currentPage:state.currentPage??ctx.currentPage});
  if(!pages.length)return;
  if(step.op==='remove_pages'){
    if(pages.length===state.pageCount)return;
    return {operation:{kind:'remove',pages:toZeroBasedPageIndices(pages)},message:'Removed '+pages.length+' page(s)',metadata:navigation(remapSelectionAfterRemoval(state.selectedPages,pages,state.pageCount),remapCurrentAfterRemoval(current,pages,state.pageCount),state.pageCount-pages.length)};
  }
  if(step.op==='duplicate_pages')return {operation:{kind:'duplicate',pages:toZeroBasedPageIndices(pages)},message:'Duplicated '+pages.length+' page(s)',metadata:navigation(remapSelectionAfterDuplication(state.selectedPages,pages,state.pageCount),remapCurrentAfterDuplication(current,pages,state.pageCount),state.pageCount+pages.length)};
  if(step.op==='rotate_pages')return {operation:{kind:'rotate',pages:toZeroBasedPageIndices(pages),degrees:step.degrees},message:'Rotated '+pages.length+' page(s) by '+step.degrees+'°'};
  if(step.op==='insert_image'){
    if(!step.base64Image?.trim()||step.donorFileId)return;
    try{const image=parseDataImageSource(step.base64Image);return {operation:{kind:'image',options:{pages:toZeroBasedPageIndices(pages),x:step.x,y:step.y,width:step.width,height:step.height,scale:step.scale,imageBytes:image.bytes,mimeType:image.mimeType}},message:'Inserted image on '+pages.length+' page(s)'};}catch{return;}
  }
  return {operation:{kind:'text',options:nativeTextOptions(step,pages,ctx)},message:'Drew text on '+pages.length+' page(s)'};
}
