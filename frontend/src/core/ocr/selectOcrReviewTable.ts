import type { OcrDocumentResult, OcrTableBlock } from './types';
import { resolveOcrSourcePageIndex } from './ocrPageSourceIndex';

/** Review the first table in the captured OCR scope, not the last viewport
 * page or whichever worker happened to return first. The parent page owns
 * its table geometry even when legacy blocks omit page identity. */
export function selectOcrReviewTable(result: OcrDocumentResult, selectedPages: readonly number[]): OcrTableBlock | null {
  const scope = result.coverage?.requestedPageIndexes ?? selectedPages;
  const order = new Map(scope.map((index, ordinal) => [index, ordinal]));
  const pages = result.pages.map((page, ordinal) => ({
    page, index: resolveOcrSourcePageIndex(page, ordinal),
  })).sort((a, b) =>
    (order.get(a.index) ?? Infinity) - (order.get(b.index) ?? Infinity) || a.index - b.index);
  for (const { page, index } of pages) {
    const block = page.blocks.find((item): item is OcrTableBlock => item.type === 'table');
    if (block) return { ...block, pageIndex: index, pageId: page.pageId ?? block.pageId };
  }
  return null;
}
