import { collectTableReviewCorrections,mergeTableReviewCorrections,collectTableCorrectionReverts } from '@/core/ocr/ocrTableReviewCorrections';
import {currentTableReviewOwner} from '@/core/ocr/currentTableReviewOwner';
import { recomputeOcrDerivedState,useOcrStore } from '@/core/ocr/ocrStore';
import { useSessionStore } from '@/core/session/store';
import type { OcrTableBlock } from '@/core/ocr/types';
import type { OcrTableReviewModel } from '@/core/ocr/ocrTableReviewModel';

export function saveOcrTableReviewCorrections(documentFingerprint:string,block:OcrTableBlock,model:OcrTableReviewModel){
 const state=useOcrStore.getState(),session=useSessionStore.getState(),key=session.documentKey;
 if(!state.result||state.result.documentFingerprint!==documentFingerprint||(key&&key!==documentFingerprint)||(state.result.coverage?.revisionId&&state.result.coverage.revisionId!==session.activeRevisionId))
  return {saved:0,notice:'Source changed. Insert the edited table separately or reopen its source review.'};
 const current=currentTableReviewOwner(state.correctedResult??state.result,block);
 if(!current)return {saved:0,notice:'Table readings changed. Reopen the source review; unsaved edits remain available for insertion.'};
 const now=new Date().toISOString();
 const result=collectTableReviewCorrections(state.result,current,model,state.corrections,now);
 if(result.corrections.length)useOcrStore.setState(recomputeOcrDerivedState({...state,
  corrections:mergeTableReviewCorrections(state.corrections,result.corrections),dirty:true,lastUpdatedAt:now}));
 return {saved:result.corrections.length,notice:result.corrections.length+' source correction(s) saved.'+(result.skipped?' '+result.skipped+' reading(s) lack unique source ownership; use Insert Table to retain those local edits.':'')};
}

export function revertOcrTableReviewCorrections(documentFingerprint:string,block:OcrTableBlock){
 const state=useOcrStore.getState(),session=useSessionStore.getState(),key=session.documentKey;
 if(!state.result||state.result.documentFingerprint!==documentFingerprint||(key&&key!==documentFingerprint)||(state.result.coverage?.revisionId&&state.result.coverage.revisionId!==session.activeRevisionId))return {saved:0,notice:'Source changed. Reopen its source review.'};
 const current=currentTableReviewOwner(state.correctedResult??state.result,block);
 if(!current)return {saved:0,notice:'Table readings changed. Reopen the source review before reverting.'};
 const ids=new Set(collectTableCorrectionReverts(state.result,current,state.corrections));
 if(ids.size)useOcrStore.setState(recomputeOcrDerivedState({...state,corrections:state.corrections.filter(c=>!ids.has(c.id)),dirty:true,lastUpdatedAt:new Date().toISOString()}));
 return {saved:ids.size,notice:ids.size+' saved correction(s) reverted to original source readings.'};
}
