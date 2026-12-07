import type {MacroExecutionContext,MacroStep} from './types';
import type {MacroMutableState} from './registry';
import type {WorkflowPdfOperation,DeferredPdfEdit} from './workers/calloutWriteProtocol';
import {resolvePageSelector,toZeroBasedPageIndices} from './steps/page-ops';

type TextStep=Extract<MacroStep,{op:'draw_text_on_pages'}>;
export function nativeTextOptions(step:TextStep,pages:number[],ctx:MacroExecutionContext):Extract<WorkflowPdfOperation,{kind:'text'}>['options']{
  return {pages:toZeroBasedPageIndices(pages),text:step.text,x:step.x,y:step.y,fontSize:step.fontSize,
    color:step.color??'#111827',opacity:step.opacity??0.95,align:step.align??'left',rotation:step.rotation,
    fileName:ctx.fileName,now:ctx.now??new Date(),enablePageNumberToken:step.pageNumberToken??true,
    enableFileNameToken:step.fileNameToken??false,enableDateToken:step.dateToken??false};
}
/** Only operations independent of intermediate bytes, page count, selection,
 * and staged Writer geometry can share a checkpoint. Other steps are barriers. */
export function planDeferredPdfEdit(step:MacroStep,ctx:MacroExecutionContext,state:MacroMutableState):{operation:DeferredPdfEdit;message:string}|undefined{
  if(step.enabled===false||state.writerState?.elements.length||state.pageTargetsUncertain||state.selectionUncertain)return;
  if(step.op!=='rotate_pages'&&step.op!=='draw_text_on_pages')return;
  const pages=resolvePageSelector(step.selector,{pageCount:state.pageCount,selectedPages:state.selectedPages,currentPage:state.currentPage??ctx.currentPage});
  if(!pages.length)return;
  if(step.op==='rotate_pages')return {operation:{kind:'rotate',pages:toZeroBasedPageIndices(pages),degrees:step.degrees},message:'Rotated '+pages.length+' page(s) by '+step.degrees+'°'};
  return {operation:{kind:'text',options:nativeTextOptions(step,pages,ctx)},message:'Drew text on '+pages.length+' page(s)'};
}
