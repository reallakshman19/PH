import type { PdfRect, WriterElementV2, WriterPageViewport } from './types';

export function canAutoSizeWriterBox(element: WriterElementV2, viewport: WriterPageViewport): boolean {
  return (element.type === 'richTextBox' || element.type === 'richNote')
    && !element.hidden && !element.locked
    && (viewport.rotation ?? 0) === 0 && Number.isFinite(viewport.scale) && viewport.scale > 0;
}

/** Size in document points, not zoomed pixels. Keep the box's top and width,
 * and keep manual height as the floor so a text edit doesn't collapse layout. */
export function fitWriterBoxHeight(
  element: WriterElementV2,
  viewport: WriterPageViewport,
  contentHeight: number | undefined,
  bottomMargin: number,
): { rect: PdfRect; overflow: boolean } | null {
  if (!canAutoSizeWriterBox(element, viewport) || !contentHeight || !Number.isFinite(contentHeight) || contentHeight <= 0) return null;
  const { rect, style } = element;
  const top = rect.y + rect.height;
  // A box deliberately placed below the margin may use its current footprint,
  // but cannot grow into the reserved margin or outside the physical sheet.
  const limit = Math.min(top, Math.max(rect.height, top - Math.max(0, bottomMargin)));
  if (!Number.isFinite(limit) || limit <= 0 || top > viewport.pdfHeight + 0.025) return null;
  const border = style.borderWidth ?? 1;
  const padding = style.padding ?? 8;
  const needed = Math.ceil(contentHeight + 2 * (padding + border) + 4);
  const height = Math.max(0, Math.min(limit, Math.max(rect.height, needed)));
  return {
    rect: Math.abs(height - rect.height) < 0.025 ? rect : { ...rect, y: top - height, height },
    overflow: needed > limit + 0.025,
  };
}
