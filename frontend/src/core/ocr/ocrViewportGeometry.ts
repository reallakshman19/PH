import type { PdfRect } from '../writer-v2/types';
import type { OcrAffineTransform } from './types';

/**
 * PDF.js viewport coordinates are top-origin CSS pixels. PDF coordinates
 * are bottom-origin unrotated user space, including non-zero CropBox offsets.
 * Never infer the conversion from viewport height / zoom: use PDF.js' inverse.
 */
export interface OcrPdfViewport {
  width: number;
  height: number;
  transform?: readonly number[];
  convertToPdfPoint(x: number, y: number): number[];
  convertToViewportRectangle(rect: number[]): number[];
}

export function isValidOcrAffineTransform(
  value: unknown,
): value is OcrAffineTransform {
  if (!value || (typeof value !== 'object')) {
    return false;
  }
  const seq = value as ArrayLike<unknown>;
  if (typeof seq.length !== 'number' || seq.length < 6) {
    return false;
  }
  for (let i = 0; i < 6; i += 1) {
    const n = seq[i];
    if (typeof n !== 'number' || !Number.isFinite(n)) {
      return false;
    }
  }
  return true;
}

export function cloneOcrAffineTransform(
  value: unknown,
): [number, number, number, number, number, number] | undefined {
  if (!isValidOcrAffineTransform(value)) {
    return undefined;
  }
  const clean = (n: number): number => (n === 0 ? 0 : n);
  return [
    clean(Number(value[0])),
    clean(Number(value[1])),
    clean(Number(value[2])),
    clean(Number(value[3])),
    clean(Number(value[4])),
    clean(Number(value[5])),
  ];
}

/** Copy optional measured line evidence without sharing mutable coordinate
 * arrays or accepting malformed values from older project archives. */
export function cloneNativeLineBaseline(value: unknown): {origin:[number,number];axis:[number,number]} | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const {origin, axis} = value as {origin?:unknown;axis?:unknown};
  const pair = (v: unknown): v is [number,number] =>
    Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
  if (!pair(origin) || !pair(axis) || Math.hypot(...axis) === 0) return undefined;
  return {origin:[...origin],axis:[...axis]};
}

/**
 * Captures a plain 6-number affine transform from a scale-one PDF.js viewport.
 * Prefers `viewport.transform`; if a mock viewport provides `convertToPdfPoint`
 * without `transform`, inverts that affine map cleanly. Never invents a transform
 * solely from viewport dimensions.
 */
export function extractScaleOneViewportTransform(
  baseViewport: {
    transform?: ArrayLike<number>;
    convertToPdfPoint?: (x: number, y: number) => number[];
  } | null | undefined,
): [number, number, number, number, number, number] | undefined {
  if (!baseViewport) {
    return undefined;
  }

  const direct = cloneOcrAffineTransform(baseViewport.transform);
  if (direct) {
    return direct;
  }

  if (typeof baseViewport.convertToPdfPoint === 'function') {
    const p0 = baseViewport.convertToPdfPoint(0, 0);
    const px = baseViewport.convertToPdfPoint(1, 0);
    const py = baseViewport.convertToPdfPoint(0, 1);
    if (
      p0.length >= 2
      && px.length >= 2
      && py.length >= 2
      && p0.every(Number.isFinite)
      && px.every(Number.isFinite)
      && py.every(Number.isFinite)
    ) {
      // pdf = M_inv * vp + p0  ==>  vp = M * (pdf - p0)
      const invA = px[0] - p0[0];
      const invB = px[1] - p0[1];
      const invC = py[0] - p0[0];
      const invD = py[1] - p0[1];
      const det = invA * invD - invB * invC;
      if (Math.abs(det) > 1e-9) {
        const a = invD / det;
        const b = -invB / det;
        const c = -invC / det;
        const d = invA / det;
        const e = -(a * p0[0] + c * p0[1]);
        const f = -(b * p0[0] + d * p0[1]);
        const derived = [a, b, c, d, e, f] as const;
        if (derived.every(Number.isFinite)) {
          return cloneOcrAffineTransform(derived);
        }
      }
    }
  }

  return undefined;
}

/**
 * Projects all four corners of a PDF user-space rectangle using a 6-number
 * affine transform `[a, b, c, d, e, f]` into axis-aligned bounds in display space.
 */
export function projectRectWithAffineTransform(
  rect: PdfRect,
  transform: OcrAffineTransform,
): PdfRect {
  const [a, b, c, d, e, f] = transform;
  const rx = rect.x ?? 0;
  const ry = rect.y ?? 0;
  const rw = Math.max(0, rect.width ?? 0);
  const rh = Math.max(0, rect.height ?? 0);

  const corners: ReadonlyArray<readonly [number, number]> = [
    [rx, ry],
    [rx + rw, ry],
    [rx, ry + rh],
    [rx + rw, ry + rh],
  ];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const [px, py] of corners) {
    const dx = a * px + c * py + e;
    const dy = b * px + d * py + f;
    if (dx < minX) minX = dx;
    if (dx > maxX) maxX = dx;
    if (dy < minY) minY = dy;
    if (dy > maxY) maxY = dy;
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

/**
 * Rotates an existing scale-one full-page viewport transform clockwise by
 * `rotationDelta` degrees (`0 | 90 | 180 | 270`) around the prior viewport dimensions
 * `(beforeViewportWidth, beforeViewportHeight)` when PDF user space itself stays fixed.
 */
export function rotateViewportTransformClockwise(
  transform: OcrAffineTransform,
  beforeViewportWidth: number,
  beforeViewportHeight: number,
  rotationDelta: number,
): [number, number, number, number, number, number] {
  const angle = ((rotationDelta % 360) + 360) % 360;
  const [a, b, c, d, e, f] = transform;

  if (angle === 90) {
    // (vx', vy') = (beforeH - vy, vx)
    return cloneOcrAffineTransform([
      -b,
      a,
      -d,
      c,
      beforeViewportHeight - f,
      e,
    ])!;
  }

  if (angle === 180) {
    // (vx', vy') = (beforeW - vx, beforeH - vy)
    return cloneOcrAffineTransform([
      -a,
      -b,
      -c,
      -d,
      beforeViewportWidth - e,
      beforeViewportHeight - f,
    ])!;
  }

  if (angle === 270) {
    // (vx', vy') = (vy, beforeW - vx)
    return cloneOcrAffineTransform([
      b,
      -a,
      d,
      -c,
      f,
      beforeViewportWidth - e,
    ])!;
  }

  return cloneOcrAffineTransform([a, b, c, d, e, f])!;
}

export function viewportSelectionToPdfRect(
  viewport: OcrPdfViewport,
  rect: PdfRect,
): PdfRect {
  const corners = [
    viewport.convertToPdfPoint(rect.x, rect.y),
    viewport.convertToPdfPoint(rect.x + rect.width, rect.y),
    viewport.convertToPdfPoint(rect.x, rect.y + rect.height),
    viewport.convertToPdfPoint(rect.x + rect.width, rect.y + rect.height),
  ];
  return boundsOfPoints(corners);
}

export function pdfRectToViewportSelection(
  viewport: OcrPdfViewport,
  rect: PdfRect,
): PdfRect {
  if (typeof viewport?.convertToViewportRectangle === 'function') {
    const points = viewport.convertToViewportRectangle([
      rect.x, rect.y, rect.x + rect.width, rect.y + rect.height,
    ]);
    return boundsOfPoints([[points[0], points[1]], [points[2], points[3]]]);
  }
  return {
    x: rect.x,
    y: viewport.height - rect.y - rect.height,
    width: rect.width,
    height: rect.height,
  };
}

function boundsOfPoints(points: ReadonlyArray<readonly number[]>): PdfRect {
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return {
    x,
    y,
    width: Math.max(...xs) - x,
    height: Math.max(...ys) - y,
  };
}
