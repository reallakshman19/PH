import { collectTableReviewCorrections,mergeTableReviewCorrections,collectTableCorrectionReverts } from '@/core/ocr/ocrTableReviewCorrections';
import {currentTableReviewOwner,resolveCurrentTableReviewOwner,confirmedTableCorrectionIds} from '@/core/ocr/currentTableReviewOwner';
import { recomputeOcrDerivedState,useOcrStore } from '@/core/ocr/ocrStore';
import { useSessionStore } from '@/core/session/store';
import type { OcrTableBlock } from '@/core/ocr/types';
import type { OcrTableReviewModel } from '@/core/ocr/ocrTableReviewModel';

export interface TableReviewActionResult {saved:number;notice:string;table?:OcrTableBlock}
export function readCurrentOcrTableReview(documentFingerprint:string,block:OcrTableBlock){
 const state=useOcrStore.getState(),session=useSessionStore.getState();
 if(!state.result||state.result.documentFingerprint!==documentFingerprint||state.sourceFingerprintMismatch||(session.documentKey&&session.documentKey!==documentFingerprint)||(state.result.coverage?.revisionId&&state.result.coverage.revisionId!==session.activeRevisionId))return undefined;
 return resolveCurrentTableReviewOwner(state.correctedResult,block);
}
export function saveOcrTableReviewCorrections(documentFingerprint:string,block:OcrTableBlock,model:OcrTableReviewModel):TableReviewActionResult{
 const state=useOcrStore.getState(),session=useSessionStore.getState(),key=session.documentKey;
 if(!state.result||state.result.documentFingerprint!==documentFingerprint||state.sourceFingerprintMismatch||(key&&key!==documentFingerprint)||(state.result.coverage?.revisionId&&state.result.coverage.revisionId!==session.activeRevisionId))
  return {saved:0,notice:'Source changed. Insert the edited table separately or reopen its source review.'};
 const current=currentTableReviewOwner(state.correctedResult,block);
 if(!current)return {saved:0,notice:'Table readings changed. Reopen the source review; unsaved edits remain available for insertion.'};
 const now=new Date().toISOString();
 const result=collectTableReviewCorrections(state.result,current,model,state.corrections,now);
 if(result.corrections.length)useOcrStore.setState(recomputeOcrDerivedState({...state,
  corrections:mergeTableReviewCorrections(state.corrections,result.corrections),dirty:true,lastUpdatedAt:now}));
 const published=useOcrStore.getState(),table=readCurrentOcrTableReview(documentFingerprint,block);
 const applied=new Set(confirmedTableCorrectionIds(published.correctedResult,block,result.corrections));
 const saved=result.corrections.filter(c=>applied.has(c.id)&&published.corrections.some(p=>p.id===c.id&&p.correctedText===c.correctedText)).length;
 const pending=result.corrections.length-saved+result.skipped;
 return {saved,table,notice:saved+' source correction(s) saved.'+(pending?' '+pending+' reading(s) were not applied; local edits remain available for insertion.':'')};
}

export function revertOcrTableReviewCorrections(documentFingerprint:string,block:OcrTableBlock):TableReviewActionResult{
 const state=useOcrStore.getState(),session=useSessionStore.getState(),key=session.documentKey;
 if(!state.result||state.result.documentFingerprint!==documentFingerprint||state.sourceFingerprintMismatch||(key&&key!==documentFingerprint)||(state.result.coverage?.revisionId&&state.result.coverage.revisionId!==session.activeRevisionId))return {saved:0,notice:'Source changed. Reopen its source review.'};
 const current=currentTableReviewOwner(state.correctedResult,block);
 if(!current)return {saved:0,notice:'Table readings changed. Reopen the source review before reverting.'};
 const ids=new Set(collectTableCorrectionReverts(state.result,current,state.corrections));
 if(ids.size)useOcrStore.setState(recomputeOcrDerivedState({...state,corrections:state.corrections.filter(c=>!ids.has(c.id)),dirty:true,lastUpdatedAt:new Date().toISOString()}));
 const published=useOcrStore.getState(),table=readCurrentOcrTableReview(documentFingerprint,block);
 const remaining=new Set(published.corrections.map(c=>c.id)),saved=[...ids].filter(id=>!remaining.has(id)).length;
 return {saved,table,notice:saved+' saved correction(s) reverted to original source readings.'};
}
