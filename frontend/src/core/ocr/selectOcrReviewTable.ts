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
