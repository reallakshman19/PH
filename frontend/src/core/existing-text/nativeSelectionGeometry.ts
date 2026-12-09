/** Presentation geometry only: never supplies mutation authority. */
export type SelectionPoint = readonly [number, number];
export interface NativeSelectionClip {
  readonly transform: readonly number[];
  readonly box: readonly number[];
}
export type SelectionPolygon = readonly SelectionPoint[];
const cross = (a: SelectionPoint, b: SelectionPoint, p: SelectionPoint) =>
  (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
function area(poly: SelectionPolygon): number {
  if (poly.length < 3) return 0;
  const origin = poly[0];
  return poly.slice(1, -1).reduce((sum, p, i) => sum + cross(origin, p, poly[i + 2]), 0) / 2;
}
function finitePolygon(poly: SelectionPolygon): boolean {
  return poly.length >= 3 && poly.every(p => p.every(Number.isFinite)) && Number.isFinite(area(poly));
}
/** A transformed PDF rectangle, with the original winding preserved. */
export function clipPolygon(clip: NativeSelectionClip): SelectionPolygon | undefined {
  const { transform: m, box } = clip;
  if (m.length !== 6 || box.length !== 4 || ![...m, ...box].every(Number.isFinite)) return;
  const [a,b,c,d,e,f] = m;
  const [x0,y0,x1,y1] = box;
  if (x1 <= x0 || y1 <= y0 || a*d-b*c === 0) return [];
  const polygon: SelectionPoint[] = [[x0,y0],[x1,y0],[x1,y1],[x0,y1]].map(([x,y]) => [a*x+c*y+e,b*x+d*y+f]);
  return finitePolygon(polygon) ? polygon : undefined;
}
/** Convex polygon intersection; empty is distinct from unknown clip geometry. */
export function intersectSelectionPolygon(subject: SelectionPolygon, clip: SelectionPolygon): SelectionPolygon {
  if (!finitePolygon(subject) || !finitePolygon(clip) || area(clip) === 0) return [];
  const winding = Math.sign(area(clip));
  let result = [...subject];
  for (let i = 0; i < clip.length && result.length; i++) {
    const a = clip[i], b = clip[(i+1)%clip.length];
    const input = result; result = [];
    let prev = input[input.length-1];
    let dp = winding * cross(a,b,prev);
    for (const curr of input) {
      const dc = winding * cross(a,b,curr);
      if ((dp >= 0) !== (dc >= 0)) {
        const t = dp / (dp - dc);
        result.push([prev[0]+t*(curr[0]-prev[0]),prev[1]+t*(curr[1]-prev[1])]);
      }
      if (dc >= 0) result.push(curr);
      prev = curr; dp = dc;
    }
  }
  return finitePolygon(result) && Math.abs(area(result)) > 0 ? result : [];
}
/** Existing em envelope (not glyph outline), clipped only by known Form BBoxes. */
export function visibleTextSelectionPolygon(envelope: SelectionPolygon, clips: readonly NativeSelectionClip[]): SelectionPolygon {
  if (!finitePolygon(envelope) || area(envelope) === 0) return [];
  let result = envelope;
  for (const clip of clips) {
    const polygon = clipPolygon(clip);
    // Unknown is not invisibility; retain the existing editing route.
    if (polygon === undefined) continue;
    result = intersectSelectionPolygon(result, polygon);
    if (!result.length) break;
  }
  return result;
}
export function selectionPolygonContains(poly: SelectionPolygon, x: number, y: number): boolean {
  if (!finitePolygon(poly) || area(poly) === 0 || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  const winding = Math.sign(area(poly));
  return poly.every((a,i) => winding * cross(a,poly[(i+1)%poly.length],[x,y]) >= 0);
}
