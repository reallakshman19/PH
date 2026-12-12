import type {OcrDocumentResult,OcrPageResult,OcrTableBlock,PdfRect} from './types';
import {containsRegionRect} from './guidedRegionGeometry';
import {listOcrReviewTables,findOcrReviewCellOwner} from './selectOcrReviewTable';
import {renameOcrTableReviewColumn,updateOcrTableReviewCellText,type OcrTableReviewModel} from './ocrTableReviewModel';

/** Only unique physical master cells are eligible for a visible source crop. */
export function retryableSourceCells(table:OcrTableBlock){
 const cells=table.rows.flatMap((row,r)=>row.cells.map((cell,c)=>({cell,label:'Row '+(r+1)+' · cell '+(c+1)})));
 const counts=new Map<string,number>();for(const {cell} of cells)counts.set(cell.id,(counts.get(cell.id)??0)+1);
 return cells.filter(({cell})=>counts.get(cell.id)===1&&containsRegionRect(table.bbox??table.rect,cell.bbox));
}
/** Retain only situated, unique words, ordered as returned by the existing
 * region engine. Unlocated or boundary-crossing text is not a cell candidate. */
export function cellRetryReading(page:OcrPageResult,rect:PdfRect,expected?:Pick<OcrTableBlock,'pageIndex'|'pageId'>):string|undefined{
 const words=page.words??[];
 if(!words.length||page.geometryProvenance!=='pdf-user-space-v2'||page.unlocatedText?.length||!['success','complete','partial'].includes(page.status))return;
 const index=page.pageIndex??page.pageNumber-1;
 if(!Number.isSafeInteger(index)||index<0||expected?.pageIndex!==undefined&&expected.pageIndex!==index||expected?.pageId&&page.pageId&&page.pageId!==expected.pageId)return;
 const pageId=expected?.pageId??page.pageId;
 if(words.some(w=>w.pageIndex!==index||!!(w.pageId&&pageId&&w.pageId!==pageId)||!containsRegionRect(rect,w.bbox))||new Set(words.map(w=>w.id)).size!==words.length)return;
 let previous:string|undefined,result='';
 for(const word of words){
  if(!word.text.trim())continue;
  if(result)result+=previous&&word.lineId&&previous!==word.lineId?'\n':' ';
  result+=word.text;previous=word.lineId;
 }
 return result||undefined;
}
/** Explicit review action only. The normal Save corrections flow remains
 * responsible for committing a draft. Never apply to a foreign or covered slot. */
export function applyCellRetryReading(model:OcrTableReviewModel,tableId:string,cellId:string,text:string):OcrTableReviewModel{
 if(model.sourceBlockId!==tableId||!text.trim())return model;
 const headers=model.columns.flatMap((c,i)=>c.sourceCellId===cellId?[i]:[]);
 const cells=model.rows.flatMap(row=>row.cells.filter(c=>c.sourceCellId===cellId&&!c.mergedInto));
 if(headers.length+cells.length!==1)return model;
 if(headers.length)return renameOcrTableReviewColumn(model,{columnIndex:headers[0],label:text});
 return updateOcrTableReviewCellText(model,{rowIndex:cells[0].rowIndex,columnIndex:cells[0].columnIndex,text});
}

/** Bind retry to the selected, uniquely owned source cell in the current
 * result. List entries retain the source rows reference; a replaced reading
 * or competing physical table is never a valid destination for an old crop. */
export function isCurrentRetryCell(result:OcrDocumentResult|null,documentFingerprint:string,table:OcrTableBlock,cellId:string):boolean{
 if(!result||result.documentFingerprint!==documentFingerprint||table.pageIndex===undefined||!Number.isSafeInteger(table.pageIndex)||table.pageIndex<0)return false;
 const owner=findOcrReviewCellOwner(listOcrReviewTables(result,[table.pageIndex]),{pageIndex:table.pageIndex,pageId:table.pageId,blockId:table.id,cellId});
 return !!owner&&owner.geometryProvenance==='pdf-user-space-v2'&&owner.block.rows===table.rows;
}
