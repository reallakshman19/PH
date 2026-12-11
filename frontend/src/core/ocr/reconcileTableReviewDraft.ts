import type {OcrTableReviewModel,OcrTableReviewCell,OcrTableReviewColumn} from './ocrTableReviewModel';

function uniqueById<T extends {id:string}>(items:readonly T[]){
 const out=new Map<string,T>(),counts=new Map<string,number>();
 for(const item of items){counts.set(item.id,(counts.get(item.id)??0)+1);out.set(item.id,item);}
 for(const [id,count] of counts)if(count!==1)out.delete(id);
 return out;
}
/** A saved correction is the new editing baseline. Preserve only unsaved
 * local edits whose physical owner and original reading remain unchanged.
 * A stale draft never masks a newly recognized or corrected source cell. */
export function reconcileTableReviewDraft(draft:OcrTableReviewModel|null,next:OcrTableReviewModel):OcrTableReviewModel{
 if(!draft||draft.sourceBlockId!==next.sourceBlockId||draft.pageIndex!==next.pageIndex||draft.sourcePageId!==next.sourcePageId||draft.sourceHeaderInLabels!==next.sourceHeaderInLabels)return next;
 const cells=uniqueById(draft.rows.flatMap(row=>row.cells)),columns=uniqueById(draft.columns);
 const keepCell=(fresh:OcrTableReviewCell)=>{
  const old=cells.get(fresh.id);
  if(!old?.edited||old.sourceCellId!==fresh.sourceCellId||old.originalText!==fresh.originalText||fresh.text===old.text||fresh.mergedInto||old.mergedInto||old.rowSpan!==fresh.rowSpan||old.colSpan!==fresh.colSpan||old.rowIndex!==fresh.rowIndex||old.columnIndex!==fresh.columnIndex)return fresh;
  return {...fresh,text:old.text,runs:old.runs,edited:true};
 };
 const keepColumn=(fresh:OcrTableReviewColumn)=>{
  const old=columns.get(fresh.id);
  return old&&old.sourceCellId===fresh.sourceCellId&&old.originalLabel===fresh.originalLabel&&old.label!==old.originalLabel?{...fresh,label:old.label}:fresh;
 };
 return {...next,hasHeaderRow:draft.hasHeaderRow,columns:next.columns.map(keepColumn),rows:next.rows.map(row=>({...row,cells:row.cells.map(keepCell)}))};
}
