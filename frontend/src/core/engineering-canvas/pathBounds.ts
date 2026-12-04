import type { CadHarvestedPath, Point2D } from '../cad-geometry/types';
import { ellipseBounds } from './analyticEllipse';
import type { SceneRect } from '../cad-geometry/sourceScene';

/** Evaluate a cubic without replacing its original control points. */
export function cubicPoint(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: number): Point2D {
  const u = 1 - t;
  return {
    x: u*u*u*p0.x + 3*u*u*t*p1.x + 3*u*t*t*p2.x + t*t*t*p3.x,
    y: u*u*u*p0.y + 3*u*u*t*p1.y + 3*u*t*t*p2.y + t*t*t*p3.y,
  };
}

// Derivative roots in the open unit interval. Normalize the differences to
// avoid overflow/underflow in the discriminant; use the stable quadratic root.
function extrema(p0: number, p1: number, p2: number, p3: number): number[] {
  const d0 = p1 - p0, d1 = p2 - p1, d2 = p3 - p2;
  const scale = Math.max(Math.abs(d0), Math.abs(d1), Math.abs(d2));
  if (!scale || !Number.isFinite(scale)) return [];
  const x = d0 / scale, y = d1 / scale, z = d2 / scale;
  const a = x - 2*y + z, b = 2*(y-x), c = x;
  const roots: number[] = [];
  const add = (t: number) => { if (Number.isFinite(t) && t > 0 && t < 1) roots.push(t); };
  if (a === 0) {
    if (b !== 0) add(-c/b);
    return roots;
  }
  const disc = b*b - 4*a*c;
  if (disc < 0) return roots;
  const q = -0.5 * (b + (b < 0 ? -1 : 1) * Math.sqrt(disc));
  if (q === 0) add(-b/(2*a));
  else { add(q/a); add(c/q); }
  return roots;
}

/** Tight axis-aligned centerline/fill bounds; stroke bounds are separate. */
export function pathGeometryBounds(path: Pick<CadHarvestedPath, 'subpaths'|'analytic'>): SceneRect | null {
  if(path.analytic)return ellipseBounds(path.analytic);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const include = (p: Point2D) => {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  };
  for (const sub of path.subpaths) {
    let current: Point2D | undefined, start: Point2D | undefined;
    for (const op of sub.operations) {
      if (op.type === 'move') { current = start = op.point; include(op.point); }
      else if (op.type === 'line') { include(op.point); current = op.point; }
      else if (op.type === 'curve') {
        if (current) {
          const p0 = current;
          for (const t of [
            ...extrema(p0.x, op.p1.x, op.p2.x, op.p3.x),
            ...extrema(p0.y, op.p1.y, op.p2.y, op.p3.y),
          ]) include(cubicPoint(p0, op.p1, op.p2, op.p3, t));
        } else {
          include(op.p1); include(op.p2);
        }
        include(op.p3); current = op.p3;
      } else if (start) { include(start); current = start; }
    }
  }
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
  return { x: minX, y: minY, width: maxX-minX, height: maxY-minY };
}

export function expandBounds(rect: SceneRect, pad: number): SceneRect {
  return { x: rect.x-pad, y: rect.y-pad, width: rect.width+2*pad, height: rect.height+2*pad };
}

/** Conservative envelope for the currently represented Canvas stroke. */
export function pathPaintBounds(path: CadHarvestedPath, bounds = pathGeometryBounds(path)): SceneRect | null {
  if (!bounds || !path.paintingOp.includes('stroke')) return bounds;
  const hasJoin = !path.analytic && path.subpaths.some(sub =>
    sub.operations.filter(op => op.type === 'line' || op.type === 'curve').length > 1 || sub.isClosed);
  const joinFactor = hasJoin && (path.lineJoin ?? 'miter') === 'miter'
    ? Math.max(1, path.miterLimit ?? 10) : 1;
  const capFactor = path.lineCap === 'square' ? Math.SQRT2 : 1;
  const pad = Math.max(0, path.strokeWidth) / 2 * Math.max(joinFactor, capFactor);
  // Roundoff cushion proportional to the page coordinate scale.
  const error = 8 * Number.EPSILON * Math.max(1, Math.abs(bounds.x), Math.abs(bounds.y), bounds.width, bounds.height);
  return expandBounds(bounds, pad + error);
}
