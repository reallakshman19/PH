import type {OcrDocumentResult,OcrTableBlock} from './types';
import {resolveOcrSourcePageIndex} from './ocrPageSourceIndex';
/** A callback from a previous review render must not apply or revert a
 * correction against a different current displayed source. */
export function currentTableReviewOwner(result:OcrDocumentResult|null,reviewed:OcrTableBlock){
 if(!result)return undefined;
 const pages=result.pages.filter((page,i)=>resolveOcrSourcePageIndex(page,i)===reviewed.pageIndex&&page.pageId===reviewed.pageId);
 if(pages.length!==1)return undefined;
 const tables=pages[0].blocks.filter((b):b is OcrTableBlock=>b.type==='table'&&b.id===reviewed.id);
 if(tables.length!==1)return undefined;
 const current=tables[0];
 const shape=(table:OcrTableBlock)=>JSON.stringify(table.rows?.map(row=>[row.id,row.cells.map(c=>[c.id,c.text,c.rowSpan??1,c.colSpan??1])]));
 return shape(current)===shape(reviewed)?current:undefined;
}
