import type { PdfRect } from './types';

/** Decode the three normalized corners recorded by PDF.js for each painted image. */
export function readPaintedImageBoxes(
  coordinates: unknown, count: number, width: number, height: number,
): PdfRect[] | null {
  // Only mask when every expected image has a verified footprint. Repeated,
  // untracked, hidden, or excessive placements fall back to the unmasked scan.
  if (count < 1 || count > 64 || !ArrayBuffer.isView(coordinates) || coordinates instanceof DataView) return null;
  const values = coordinates as unknown as ArrayLike<number>;
  if (values.length !== count * 6) return null;
  const boxes: PdfRect[] = [];
  const pad = Math.max(2, Math.ceil(Math.max(width, height) / 1024));
  for (let i = 0; i < values.length; i += 6) {
    const x = [values[i], values[i + 2], values[i + 4], values[i + 2] + values[i + 4] - values[i]];
    const y = [values[i + 1], values[i + 3], values[i + 5], values[i + 3] + values[i + 5] - values[i + 1]];
    if (![...x, ...y].every(Number.isFinite)) return null;
    const left = Math.max(0, Math.floor(Math.min(...x) * width) - pad);
    const top = Math.max(0, Math.floor(Math.min(...y) * height) - pad);
    const right = Math.min(width, Math.ceil(Math.max(...x) * width) + pad);
    const bottom = Math.min(height, Math.ceil(Math.max(...y) * height) + pad);
    if (right <= left || bottom <= top) return null;
    boxes.push({ x: left, y: top, width: right - left, height: bottom - top });
  }
  return boxes;
}

/** Paint the complement of the union, without allocating another full canvas. */
export function maskOutsidePaintedImages(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  width: number, height: number, boxes: readonly PdfRect[],
): void {
  const edges = [...new Set([0, height, ...boxes.flatMap((box) => [box.y, box.y + box.height])])]
    .sort((a, b) => a - b);
  context.save();
  try {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = 'source-over';
    context.fillStyle = '#fff';
    for (let row = 0; row + 1 < edges.length; row += 1) {
      const top = edges[row];
      const bottom = edges[row + 1];
      const active = boxes.filter((box) => box.y <= top && box.y + box.height >= bottom)
        .sort((a, b) => a.x - b.x);
      let x = 0;
      for (const box of active) {
        if (box.x > x) context.fillRect(x, top, box.x - x, bottom - top);
        x = Math.max(x, box.x + box.width);
      }
      if (x < width) context.fillRect(x, top, width - x, bottom - top);
    }
  } finally {
    context.restore();
  }
}
