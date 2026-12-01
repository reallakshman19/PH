import type { WriterElementV2 } from '../../types';

/**
 * DOCX is reflowed content, but Writer V2 elements are PDF-page-attached.
 *
 * Sorting rule:
 * 1. pageIndex ASC
 * 2. confirmed DOCX order, then unranked (new) objects
 * 3. visual top descending, then left
 * 4. z-index, creation timestamp and stable ID
 */
export function sortWriterElementsForDocx(
  elements: readonly WriterElementV2[],
): WriterElementV2[] {
  return elements
    .slice()
    .sort((a, b) => {
      const pageDelta = a.pageIndex - b.pageIndex;
      if (pageDelta !== 0) return pageDelta;

      const aOrder = Number.isSafeInteger(a.docxOrder) && a.docxOrder! >= 0 ? a.docxOrder! : Infinity;
      const bOrder = Number.isSafeInteger(b.docxOrder) && b.docxOrder! >= 0 ? b.docxOrder! : Infinity;
      if (aOrder !== bOrder) return aOrder - bOrder;

      const yDelta = (b.rect.y + b.rect.height) - (a.rect.y + a.rect.height);
      if (yDelta !== 0) return yDelta;

      const xDelta = a.rect.x - b.rect.x;
      if (xDelta !== 0) return xDelta;

      const zDelta = a.style.zIndex - b.style.zIndex;
      if (zDelta !== 0) return zDelta;

      return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
    });
}
