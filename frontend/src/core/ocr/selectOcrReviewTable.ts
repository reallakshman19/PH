import type { OcrDocumentResult, OcrTableBlock } from './types';
import { resolveOcrSourcePageIndex } from './ocrPageSourceIndex';

/** Review the first table in the captured OCR scope, not the last viewport
 * page or whichever worker happened to return first. The parent page owns
 * its table geometry even when legacy blocks omit page identity. */
export function listOcrReviewTables(result: OcrDocumentResult, selectedPages: readonly number[]) {
  const scope = result.coverage?.requestedPageIndexes ?? selectedPages;
  const order = new Map(scope.map((index, ordinal) => [index, ordinal]));
  const pages = result.pages.map((page, ordinal) => ({
    page, index: resolveOcrSourcePageIndex(page, ordinal),
  })).sort((a, b) =>
    (order.get(a.index) ?? Infinity) - (order.get(b.index) ?? Infinity) || a.index - b.index);
  return pages.flatMap(({page,index}, pageOrdinal) => page.blocks.flatMap((block,blockOrdinal) =>
    block.type === 'table' ? [{
      key: JSON.stringify([page.pageId??index,block.id,pageOrdinal,blockOrdinal]),
      block: { ...block, pageIndex:index, pageId:page.pageId??block.pageId } as OcrTableBlock,
      viewportTransform:page.viewportTransform, geometryProvenance:page.geometryProvenance,
    }] : []));
}
export function selectOcrReviewTable(result: OcrDocumentResult, selectedPages: readonly number[]): OcrTableBlock | null {
  return listOcrReviewTables(result,selectedPages)[0]?.block??null;
}

/** Physical source review must target a unique cell, not merely the first
 * detected table or an identical text value in another cell. */
export function findOcrReviewCellOwner(tables:ReturnType<typeof listOcrReviewTables>,target:{pageIndex:number;pageId?:OcrTableBlock['pageId'];blockId:string;cellId:string}){
 const pageTables=tables.filter(t=>t.block.pageIndex===target.pageIndex&&t.block.pageId===target.pageId);
 const owners=pageTables.flatMap(t=>(t.block.rows??[]).flatMap(r=>r.cells.filter(c=>c.id===target.cellId).map(()=>t)));
 return owners.length===1&&owners[0].block.id===target.blockId?owners[0]:undefined;
}
