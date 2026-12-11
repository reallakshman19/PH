import type {OcrDocumentResult,OcrTableBlock} from './types';
import {resolveOcrSourcePageIndex} from './ocrPageSourceIndex';
/** A callback from a previous review render must not apply or revert a
 * correction against a different current displayed source. */
export function resolveCurrentTableReviewOwner(result:OcrDocumentResult|null,reviewed:OcrTableBlock){
 if(!result)return undefined;
 const pages=result.pages.filter((page,i)=>resolveOcrSourcePageIndex(page,i)===reviewed.pageIndex&&page.pageId===reviewed.pageId);
 if(pages.length!==1)return undefined;
 const tables=pages[0].blocks.filter((b):b is OcrTableBlock=>b.type==='table'&&b.id===reviewed.id);
 if(tables.length!==1)return undefined;
 return tables[0];
}
/** Save/revert callbacks additionally require that the observed reading and
 * ownership still match. Discard uses the latest physical owner, not this
 * stale-reading comparison. */
export function currentTableReviewOwner(result:OcrDocumentResult|null,reviewed:OcrTableBlock){
 const current=resolveCurrentTableReviewOwner(result,reviewed);
 if(!current)return undefined;
 const shape=(table:OcrTableBlock)=>JSON.stringify(table.rows?.map(row=>[row.id,row.cells.map(c=>[c.id,c.text,c.rowSpan??1,c.colSpan??1])]));
 return shape(current)===shape(reviewed)?current:undefined;
}

/** Count only corrections actually present in the published table and still
 * owned by exactly one physical cell. An accepted command is not proof that
 * the corrected projection has been applied. */
export function confirmedTableCorrectionIds(result:OcrDocumentResult|null,reviewed:OcrTableBlock,corrections:readonly {id:string;targetId:string;correctedText:string;documentFingerprint:string;pageIndex:number;pageId?:OcrTableBlock['pageId'];targetType:string}[]){
 const table=resolveCurrentTableReviewOwner(result,reviewed);
 if(!table||!result)return [];
 const cells=table.rows?.flatMap(r=>r.cells)??[];
 return corrections.filter(c=>{
  if(c.documentFingerprint!==result.documentFingerprint||c.pageIndex!==reviewed.pageIndex||c.pageId!==reviewed.pageId||c.targetType!=='tableCell')return false;
  const matching=cells.filter(cell=>cell.id===c.targetId);
  return matching.length===1&&matching[0].text===c.correctedText;
 }).map(c=>c.id);
}
