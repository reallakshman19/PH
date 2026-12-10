import {create} from 'zustand';
import {captureDocumentMutationOwner,isDocumentMutationOwnerCurrent,type DocumentMutationOwner} from '../session/mutationOwner';
import {useEditorStore} from '../editor/store';
import {useSourceRegionOcrRequest,dismissSourceRegionOcr} from './sourceRegionOcrRequest';
import type {OcrDocumentResult} from './types';

export interface PdfToWordRequest {id:string;owner:DocumentMutationOwner;claimed:boolean}
export const usePdfToWordRequest=create<{request:PdfToWordRequest|null}>(()=>({request:null}));
/** A UI handoff, never a second OCR controller or durable project record. */
export function requestPdfToWord(mobile:boolean):boolean{
 const owner=captureDocumentMutationOwner();
 if(!owner.session.documentKey||!owner.session.workingBytes?.byteLength||owner.session.pageCount<1)return false;
 const existing=usePdfToWordRequest.getState().request;
 if(!existing||!isDocumentMutationOwnerCurrent(existing.owner)){
  usePdfToWordRequest.setState({request:{id:crypto.randomUUID(),owner,claimed:false}});
 }
 const region=useSourceRegionOcrRequest.getState().request;
 if(region)dismissSourceRegionOcr(region.id);
 const editor=useEditorStore.getState();
 editor.setSidebarTab('ocr');editor.setLeftPanelVisible(true);
 if(mobile){editor.setMobileSheetOpen(false);editor.setMobileDrawerOpen(true);}
 return true;
}
export function claimPdfToWord(id:string):boolean{
 const request=usePdfToWordRequest.getState().request;
 if(!request||request.id!==id||request.claimed||!isDocumentMutationOwnerCurrent(request.owner))return false;
 usePdfToWordRequest.setState({request:{...request,claimed:true}});return true;
}
export function finishPdfToWord(id:string){
 if(usePdfToWordRequest.getState().request?.id===id)usePdfToWordRequest.setState({request:null});
}
/** Reuse only proven full coverage of this exact revision. A partial or legacy
 * reading is never silently labelled as a full document conversion. */
export function canReuseFullWordSource(result:OcrDocumentResult|null|undefined,documentFingerprint:string|null,revisionId:string|null,pageCount:number):boolean{
 const coverage=result?.coverage;
 return !!result&&!!documentFingerprint&&!!revisionId&&result.documentFingerprint===documentFingerprint&&
  !!coverage&&coverage.verified&&coverage.documentFingerprint===documentFingerprint&&coverage.revisionId===revisionId&&
  coverage.terminalState==='completed'&&pageCount>0&&coverage.requestedPageIndexes.length===pageCount&&
  coverage.outcomes.length===pageCount&&new Set(coverage.requestedPageIndexes).size===pageCount&&
  new Set(coverage.outcomes.map(o=>o.pageIndex)).size===pageCount&&
  coverage.requestedPageIndexes.every(i=>Number.isInteger(i)&&i>=0&&i<pageCount)&&
  coverage.outcomes.every(o=>Number.isInteger(o.pageIndex)&&o.pageIndex>=0&&o.pageIndex<pageCount&&(o.status==='completed'||o.status==='blank'))&&
  result.pages.length===pageCount&&new Set(result.pages.map(p=>p.pageIndex??p.pageNumber-1)).size===pageCount&&
  result.pages.every(p=>{const i=p.pageIndex??p.pageNumber-1;return Number.isInteger(i)&&i>=0&&i<pageCount;});
}
