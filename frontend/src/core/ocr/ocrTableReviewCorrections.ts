import { createOcrCorrection, upsertOcrCorrection, type OcrCorrection } from './ocrCorrections';
import { resolveOcrSourcePageIndex } from './ocrPageSourceIndex';
import type { OcrDocumentResult, OcrTableBlock, OcrTableCell } from './types';
import type { OcrTableReviewModel } from './ocrTableReviewModel';

/** Project edits back to the existing source correction model. Never promote
 * invented blank/recovery grid slots into source cells, or edit a stale table. */
export function collectTableReviewCorrections(
 raw: OcrDocumentResult, reviewed: OcrTableBlock, model: OcrTableReviewModel,
 existing: readonly OcrCorrection[], now: string,
) {
 const candidates=raw.pages.filter((page,i)=>resolveOcrSourcePageIndex(page,i)===reviewed.pageIndex
  &&(!reviewed.pageId? !page.pageId :page.pageId===reviewed.pageId));
 const matching=candidates.flatMap(page=>page.blocks.filter(block=>block.type==='table'&&block.id===reviewed.id));
 if(candidates.length!==1||matching.length!==1||model.sourceBlockId!==reviewed.id||model.pageIndex!==reviewed.pageIndex||model.sourcePageId!==reviewed.pageId)
  return {corrections:[] as OcrCorrection[], skipped:1};
 const rawTable=matching[0] as OcrTableBlock;
 const allCells=candidates[0].blocks.flatMap(block=>block.type==='table'?(block.rows??[]).flatMap(row=>row.cells):[]);
 const counts=new Map<string,number>();
 for(const cell of allCells)counts.set(cell.id,(counts.get(cell.id)??0)+1);
 const source=new Map<string,OcrTableCell>(rawTable.rows.flatMap(row=>row.cells).map(cell=>[cell.id,cell]));
 const displayed=new Map(reviewed.rows.flatMap(row=>row.cells).map(cell=>[cell.id,cell]));
 const edits=[...model.columns.filter(c=>c.originalLabel===undefined||c.originalLabel!==c.label).map(c=>({id:c.sourceCellId,text:c.label,original:c.originalLabel})),...model.rows.flatMap(r=>r.cells.filter(c=>!c.mergedInto&&c.edited).map(c=>({id:c.sourceCellId,text:c.text,original:c.originalText})))];
 const editClaims=new Map<string,number>();for(const edit of edits)if(edit.id)editClaims.set(edit.id,(editClaims.get(edit.id)??0)+1);
 const corrections:OcrCorrection[]=[];let skipped=0;
 for(const edit of edits){
  if(!edit.id){if(edit.text.trim())skipped++;continue;}
  const before=source.get(edit.id),view=displayed.get(edit.id);
  if(!before||!view||counts.get(edit.id)!==1||editClaims.get(edit.id)!==1||(edit.original!==undefined&&edit.original!==view.text)){skipped++;continue;}
  if(edit.text===view.text)continue;
  const priors=existing.filter(c=>c.documentFingerprint===raw.documentFingerprint&&c.pageIndex===reviewed.pageIndex
   &&c.targetType==='tableCell'&&c.targetId===before.id&&(!c.pageId||c.pageId===reviewed.pageId));
  if(priors.length>1){skipped++;continue;}
  const prior=priors[0];
  if((prior?.correctedText??before.text)!==view.text){skipped++;continue;}
  const correction=createOcrCorrection({id:prior?.id??JSON.stringify(['table-review',raw.documentFingerprint,reviewed.pageId??reviewed.pageIndex,before.id]),
   documentFingerprint:raw.documentFingerprint,pageId:reviewed.pageId,pageIndex:reviewed.pageIndex!,
   targetId:before.id,targetType:'tableCell',originalText:prior?.originalText??before.text,correctedText:edit.text,bbox:before.bbox,now});
  corrections.push({...correction,createdAt:prior?.createdAt??correction.createdAt});
 }
 return {corrections,skipped};
}
export function mergeTableReviewCorrections(existing:OcrCorrection[], corrections:readonly OcrCorrection[]){
 return corrections.reduce((all, correction)=>upsertOcrCorrection(all,correction),existing);
}

/** Revert only source-owned table-cell corrections from this exact view.
 * Local insert-only draft data and all unrelated corrections remain separate. */
export function collectTableCorrectionReverts(raw:OcrDocumentResult,reviewed:OcrTableBlock,existing:readonly OcrCorrection[]){
 const pages=raw.pages.filter((page,i)=>resolveOcrSourcePageIndex(page,i)===reviewed.pageIndex&&page.pageId===reviewed.pageId);
 if(pages.length!==1)return [];
 const tables=pages[0].blocks.filter((block):block is OcrTableBlock=>block.type==='table');
 const matches=tables.filter(table=>table.id===reviewed.id);
 if(matches.length!==1)return [];
 const counts=new Map<string,number>();
 for(const table of tables)for(const row of table.rows)for(const cell of row.cells)counts.set(cell.id,(counts.get(cell.id)??0)+1);
 const rawCells=new Map(matches[0].rows.flatMap(row=>row.cells).map(cell=>[cell.id,cell]));
 const shown=new Map(reviewed.rows.flatMap(row=>row.cells).map(cell=>[cell.id,cell]));
 const eligible=existing.filter(c=>c.documentFingerprint===raw.documentFingerprint&&c.pageIndex===reviewed.pageIndex&&c.pageId===reviewed.pageId&&c.targetType==='tableCell'&&counts.get(c.targetId)===1&&rawCells.get(c.targetId)?.text===c.originalText&&shown.get(c.targetId)?.text===c.correctedText);
 const claims=new Map<string,number>();for(const c of eligible)claims.set(c.targetId,(claims.get(c.targetId)??0)+1);
 return eligible.filter(c=>claims.get(c.targetId)===1).map(c=>c.id);
}
