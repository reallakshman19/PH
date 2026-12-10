import { collectTableReviewCorrections,mergeTableReviewCorrections } from '@/core/ocr/ocrTableReviewCorrections';
import { recomputeOcrDerivedState,useOcrStore } from '@/core/ocr/ocrStore';
import { useSessionStore } from '@/core/session/store';
import type { OcrTableBlock } from '@/core/ocr/types';
import type { OcrTableReviewModel } from '@/core/ocr/ocrTableReviewModel';

export function saveOcrTableReviewCorrections(documentFingerprint:string,block:OcrTableBlock,model:OcrTableReviewModel){
 const state=useOcrStore.getState(),key=useSessionStore.getState().documentKey;
 if(!state.result||state.result.documentFingerprint!==documentFingerprint||(key&&key!==documentFingerprint))
  return {saved:0,notice:'Source changed. Insert the edited table separately or reopen its source review.'};
 const now=new Date().toISOString();
 const result=collectTableReviewCorrections(state.result,block,model,state.corrections,now);
 if(result.corrections.length)useOcrStore.setState(recomputeOcrDerivedState({...state,
  corrections:mergeTableReviewCorrections(state.corrections,result.corrections),dirty:true,lastUpdatedAt:now}));
 return {saved:result.corrections.length,notice:result.corrections.length+' source correction(s) saved.'+(result.skipped?' '+result.skipped+' reading(s) lack unique source ownership; use Insert Table to retain those local edits.':'')};
}
