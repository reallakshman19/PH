import type { PdfRect } from '../types';
import { visitOcrInkComponents } from '../preprocessing/ocrInkComponents';

export const OCR_RULED_TABLE_REVIEW_SOURCE = 'ocr-ruled-table-review';

function intersectionArea(a: PdfRect, b: PdfRect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return Math.max(0, width) * Math.max(0, height);
}

export function findOcrRuledTableRegions(gray: Uint8Array, width: number, height: number): PdfRect[] {
  const candidates: PdfRect[] = [];
  for (const threshold of [154, 175, 195]) {
    const mask = new Uint8Array(gray.length);
    for (let y = 3; y < height - 3; y += 1) {
      for (let x = 3; x < width - 3; x += 1) {
        const pixel = y * width + x;
        if (gray[pixel] <= threshold) mask[pixel] = 1;
      }
    }

    visitOcrInkComponents(mask, width, height, (bounds, points, size) => {
      const spanX = bounds.right - bounds.left;
      const spanY = bounds.bottom - bounds.top;
      const density = size / (spanX * spanY);
      if (spanX < 0.3 * width || spanY < 0.12 * height || spanY > 0.9 * height
        || density < 0.004 || density > 0.064) return;

      const columns = new Uint16Array(spanX);
      const upperColumns = new Uint8Array(spanX);
      const lowerColumns = new Uint8Array(spanX);
      for (let i = 0; i < size; i += 1) {
        const x = points[i] % width - bounds.left;
        const y = Math.floor(points[i] / width) - bounds.top;
        columns[x] += 1;
        if (y < 0.3 * spanY) upperColumns[x] = 1;
        if (y > 0.7 * spanY) lowerColumns[x] = 1;
      }
      const upperSpan = upperColumns.reduce((sum, value) => sum + value, 0);
      const lowerSpan = lowerColumns.reduce((sum, value) => sum + value, 0);
      if (Math.min(upperSpan, lowerSpan) < 0.38 * spanX) return;

      // A narrow band allows for the gentle curvature and skew of a photographed table.
      const halfBand = Math.max(2, Math.round(spanX * 0.011));
      let firstUpright = -1;
      let lastUpright = -1;
      let uprightCount = 0;
      for (let x = 0; x < spanX; x += 1) {
        let ink = 0;
        for (let column = Math.max(0, x - halfBand); column <= Math.min(spanX - 1, x + halfBand); column += 1) {
          ink += columns[column];
        }
        if (ink < 0.43 * spanY) continue;
        if (firstUpright === -1) firstUpright = x;
        if (lastUpright === -1 || x - lastUpright > Math.max(7, spanX * 0.05)) uprightCount += 1;
        lastUpright = x;
      }
      if (uprightCount < 3 || lastUpright - firstUpright < 0.26 * spanX) return;
      candidates.push({ x: bounds.left, y: bounds.top, width: spanX, height: spanY });
    });
  }

  candidates.sort((a, b) => b.width * b.height - a.width * a.height);
  const selected: PdfRect[] = [];
  for (const candidate of candidates) {
    if (selected.some((previous) => intersectionArea(previous, candidate) > 0.65 * candidate.width * candidate.height)) {
      continue;
    }
    const padding = Math.max(3, Math.round(candidate.width * 0.025));
    const x = Math.max(0, candidate.x - padding);
    const y = Math.max(0, candidate.y - padding);
    selected.push({
      x, y,
      width: Math.min(width, candidate.x + candidate.width + padding) - x,
      height: Math.min(height, candidate.y + candidate.height + padding) - y,
    });
    if (selected.length === 2) break;
  }
  return selected;
}
