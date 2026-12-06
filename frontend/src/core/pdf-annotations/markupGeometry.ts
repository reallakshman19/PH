import type { Rect } from '@/core/annotations/types';
import { pdfPointToPageView, pageViewPointToPdf, type PdfPageSpace } from '../cad-geometry/pageSpace';

/**
 * PDF.js draws the displayed crop rectangle after /Rotate; pdf-lib stores
 * annotation /Rect and /QuadPoints in unrotated default user space.
 * These functions deliberately operate only on markup/mask annotations.
 */
export type MarkupSpace = Omit<PdfPageSpace, 'scale'>;
export interface PdfPoint { x: number; y: number }

export function createMarkupSpace(
  crop: { x: number; y: number; width: number; height: number },
  angle: number,
): MarkupSpace {
  const rotation = ((angle % 360) + 360) % 360;
  if (rotation !== 0 && rotation !== 90 && rotation !== 180 && rotation !== 270) {
    throw new Error('UNSUPPORTED_MARKUP_PAGE_ROTATION');
  }
  if (![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite)
    || crop.width <= 0 || crop.height <= 0) {
    throw new Error('INVALID_MARKUP_PAGE_CROP');
  }
  return {
    cropX: crop.x, cropY: crop.y, cropWidth: crop.width, cropHeight: crop.height,
    rotation,
  };
}

export function viewPointToPdf(x: number, y: number, s: MarkupSpace): PdfPoint {
  return pageViewPointToPdf({x,y},s);
}

export function pdfPointToView(x: number, y: number, s: MarkupSpace): PdfPoint {
  return pdfPointToPageView({x,y},s);
}

function bounds(points: PdfPoint[]): [number, number, number, number] {
  return [
    Math.min(...points.map((p) => p.x)),
    Math.min(...points.map((p) => p.y)),
    Math.max(...points.map((p) => p.x)),
    Math.max(...points.map((p) => p.y)),
  ];
}

export function viewRectToPdfRect(rect: Rect, s: MarkupSpace): [number, number, number, number] {
  const { x, y, width, height } = rect;
  return bounds([
    viewPointToPdf(x, y, s), viewPointToPdf(x + width, y, s),
    viewPointToPdf(x, y + height, s), viewPointToPdf(x + width, y + height, s),
  ]);
}

export function pdfRectToViewRect(values: number[], s: MarkupSpace): Rect {
  const [x1, y1, x2, y2] = values;
  const [left, top, right, bottom] = bounds([
    pdfPointToView(x1, y1, s), pdfPointToView(x2, y1, s),
    pdfPointToView(x1, y2, s), pdfPointToView(x2, y2, s),
  ]);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function markupOrMask(type: string): boolean {
  return type === 'highlight' || type === 'underline' || type === 'strikeout'
    || type === 'squiggly' || type === 'redaction';
}
