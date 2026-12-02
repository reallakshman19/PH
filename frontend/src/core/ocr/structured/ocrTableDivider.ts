import type { DraftRect } from './ocrStructuredGeometry';

export interface TableDivider {
  axis: 'x' | 'y';
  /** Fraction of the complete scan crop, never CSS pixels. */
  fraction: number;
}

export function divideTableCrop(gray: Uint8Array, width: number, height: number, divider: TableDivider): [DraftRect, DraftRect] | undefined {
  const { axis, fraction } = divider;
  if ((axis !== 'x' && axis !== 'y') || !Number.isFinite(fraction)
    || width < 90 || height < 65 || gray.length !== width * height) return;
  const across = axis === 'x' ? width : height;
  const along = axis === 'x' ? height : width;
  const cut = Math.round(across * fraction);
  const minimum = axis === 'x' ? 90 : 65;
  if (cut < minimum || across - cut < minimum) return;

  // Only slice on a visible gutter. Reject a printed border, crossed rule,
  // glyph stroke or dense shadow; a divider does not invent an outer edge.
  const clearance = Math.max(2, Math.round(across * .002));
  const sample = (a: number, b: number) => gray[axis === 'x' ? b * width + a : a * width + b];
  let dark = 0, consecutive = 0;
  for (let b = 0; b < along; b++) {
    let marked = false;
    for (let a = cut - clearance; a < cut + clearance; a++) {
      if (sample(a, b) < 150) { dark++; marked = true; }
    }
    consecutive = marked ? consecutive + 1 : 0;
    if (consecutive >= Math.max(3, Math.round(along * .004))) return;
  }
  if (dark > along * clearance * .02) return;
  return axis === 'x'
    ? [{ x: 0, y: 0, width: cut, height }, { x: cut, y: 0, width: width - cut, height }]
    : [{ x: 0, y: 0, width, height: cut }, { x: 0, y: cut, width, height: height - cut }];
}

/** Fit one section around observed ink, keeping a margin within its own source.
 * A wide but empty gutter must not cause the existing grid detector to reject
 * an otherwise complete table whose printed border sits far from the cut. */
export function trimBlankSectionMargin(gray: Uint8Array, width: number, source: DraftRect): DraftRect {
  let left = source.x + source.width, right = source.x - 1;
  let top = source.y + source.height, bottom = source.y - 1;
  for (let y = source.y; y < source.y + source.height; y++) {
    for (let x = source.x; x < source.x + source.width; x++) {
      if (gray[y * width + x] >= 169) continue;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
  }
  if (right - left < 80 || bottom - top < 54) return source;
  const marginX = Math.max(5, Math.round((right - left + 1) * .035));
  const marginY = Math.max(5, Math.round((bottom - top + 1) * .035));
  const x = Math.max(source.x, left - marginX);
  const y = Math.max(source.y, top - marginY);
  return { x, y, width: Math.min(source.x + source.width, right + 1 + marginX) - x,
    height: Math.min(source.y + source.height, bottom + 1 + marginY) - y };
}
