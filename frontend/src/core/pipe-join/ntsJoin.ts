import { getAnnotationPageVertices } from '@/core/annotations/pointsSpace';
import type { PdfAnnotation, Point2D } from '@/core/annotations/types';
import { isPipeEligibleAnnotation } from '@/core/pipeline-geometry/pipelineCoordinateExport';

export const DEFAULT_NTS_JOIN_MM = 6;
const MM_PER_POINT = 25.4 / 72;
const COINCIDENT_PT = 1e-7;
const DIRECTION_COS = Math.cos(8 * Math.PI / 180);
const BUDGET = 250_000;
export const MAX_NTS_JOINS = 512;

export type JoinEndpoint = Point2D & { annotationId: string; vertex: number };
export interface NtsJoin {
  pageNumber: number;
  /** Absent on older receipt-only joins; they are never revived as Canvas edges. */
  geometryBasis?: 'canvas-mto';
  /** Applied tolerance; legacy receipts without it used the 6 mm default. */
  sheetToleranceMm?: number;
  a: JoinEndpoint;
  b: JoinEndpoint;
}
export type JoinReason = 'ready' | 'coincident' | 'multiple matches' | 'protected geometry'
  | 'not a straight continuation' | 'line or bore missing' | 'line or bore differs';
export type JoinCandidate = NtsJoin & { gapMm: number; reason: JoinReason };
type Endpoint = JoinEndpoint & {
  outward: Point2D;
  line: string;
  bore: number | undefined;
  blocked: boolean;
  scoped: boolean;
};

export function endpointKey(a: JoinEndpoint): string {
  return JSON.stringify([a.annotationId, a.vertex]);
}
export function joinKey(join: NtsJoin): string {
  return JSON.stringify([join.pageNumber, endpointKey(join.a), endpointKey(join.b)]);
}
export function ntsGapMm(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y) * MM_PER_POINT;
}
export function validNtsLimit(limitMm: number): boolean {
  return Number.isFinite(limitMm) && limitMm > 0;
}
export function withinNtsLimit(a: Point2D, b: Point2D, limitMm: number): boolean {
  // A few ULPs cover exact-boundary conversion; display rounding is never used.
  const gap = ntsGapMm(a, b);
  return validNtsLimit(limitMm) && gap - limitMm <= Number.EPSILON * 16 * limitMm;
}
function lineTag(value?: string): string {
  const tag = value?.trim().toUpperCase() ?? '';
  return tag.startsWith('/CUSTOM') ? '' : tag;
}

export function previewNtsJoins(
  annotations: readonly PdfAnnotation[],
  pageNumber: number,
  limitMm: number,
  scopeIds: readonly string[] | null,
  saved: readonly NtsJoin[],
): { candidates: JoinCandidate[]; limited: boolean } {
  if (!validNtsLimit(limitMm)) throw new Error('Use a sheet tolerance greater than 0 mm.');
  const scope = scopeIds && new Set(scopeIds);
  const used = new Set(saved.filter(j => j.pageNumber === pageNumber).flatMap(j => [endpointKey(j.a), endpointKey(j.b)]));
  const candidates: JoinCandidate[] = [];
  const sheet = annotations.filter(a => a.pageNumber === pageNumber);
  const componentBoxes = sheet
    .filter(a => a.type === 'piping-valve' || a.type === 'piping-support')
    .map(a => a.rect);
  const tolerancePt = limitMm / MM_PER_POINT;
  // Keep cell indices incrementable for subnormal tolerances; one cell per half
  // axis already covers every admitted coordinate for huge tolerances.
  const cell = Math.max(COINCIDENT_PT, Math.min(400_001, tolerancePt));
  const grid = new Map<string, Endpoint[]>();
  const locations = new Map<string, Endpoint>();
  const origin = (value: number) => Math.floor(value / cell);

  for (const item of sheet) {
    if (!isPipeEligibleAnnotation(item) || !['line', 'arrow', 'perimeter-takeoff'].includes(item.type)) continue;
    const vertices = getAnnotationPageVertices(item);
    if (vertices.length < 2 || vertices.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y)
      || Math.abs(p.x) > 200_000 || Math.abs(p.y) > 200_000)) continue;
    const first = vertices[0], last = vertices.at(-1)!;
    const loop = Math.hypot(first.x - last.x, first.y - last.y) <= COINCIDENT_PT;
    // Include inner vertices as blockers, not join targets. This protects elbow/tee loci.
    for (const [vertex, point] of vertices.entries()) {
      const terminal = vertex === 0 || vertex === vertices.length - 1;
      const adjacent = vertices[vertex === 0 ? 1 : vertex - 1];
      const dx = point.x - adjacent.x, dy = point.y - adjacent.y, length = Math.hypot(dx, dy);
      const cap = vertex === 0 ? item.data.lineStartCap : item.data.lineEndCap;
      const endpoint: Endpoint = {
        ...point, annotationId: item.id, vertex,
        outward: length > COINCIDENT_PT ? { x: dx / length, y: dy / length } : { x: 0, y: 0 },
        scoped: terminal && (!scope || scope.has(item.id)),
        line: lineTag(item.data.branchName), bore: item.data.boreMm,
        blocked: !terminal || loop || length <= COINCIDENT_PT || item.data.locked === true
          || Boolean(cap && cap !== 'none') || item.type === 'arrow',
      };
      const id = endpointKey(endpoint);
      if (locations.has(id)) return { candidates: [], limited: true };
      locations.set(id, endpoint);
      const key = `${origin(point.x)},${origin(point.y)}`;
      const list = grid.get(key);
      if (list) list.push(endpoint); else grid.set(key, [endpoint]);
    }
  }

  const counts = new Map<string, number>();
  const pairs: { a: Endpoint; b: Endpoint }[] = [];
  let compared = 0;
  for (const a of locations.values()) {
    if (!a.scoped || used.has(endpointKey(a))) continue;
    const x = origin(a.x), y = origin(a.y);
    for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) {
      for (const b of grid.get(`${i},${j}`) ?? []) {
        if (++compared > BUDGET) return { candidates: [], limited: true };
        if (a.annotationId === b.annotationId || !withinNtsLimit(a, b, limitMm)) continue;
        const ak = endpointKey(a), bk = endpointKey(b);
        counts.set(ak, (counts.get(ak) ?? 0) + 1);
        if (b.scoped && !used.has(bk) && ak < bk) {
          if (pairs.length >= MAX_NTS_JOINS) return { candidates: [], limited: true };
          pairs.push({ a, b });
        }
      }
    }
  }

  for (const { a, b } of pairs) {
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
    const neighbor = (p: Point2D) => componentBoxes.some(r =>
      p.x >= r.x - tolerancePt && p.x <= r.x + r.width + tolerancePt && p.y >= r.y - tolerancePt && p.y <= r.y + r.height + tolerancePt);
    const forward = a.outward.x * dx + a.outward.y * dy;
    const backward = -b.outward.x * dx - b.outward.y * dy;
    let reason: JoinReason = 'ready';
    if (length <= COINCIDENT_PT) reason = 'coincident';
    else if (counts.get(endpointKey(a)) !== 1 || counts.get(endpointKey(b)) !== 1) reason = 'multiple matches';
    else if (a.blocked || b.blocked || neighbor(a) || neighbor(b)) reason = 'protected geometry';
    else if (forward / length < DIRECTION_COS || backward / length < DIRECTION_COS) reason = 'not a straight continuation';
    else if (!a.line || !b.line || !(Number.isFinite(a.bore) && a.bore! > 0 && Number.isFinite(b.bore) && b.bore! > 0)) reason = 'line or bore missing';
    else if (a.line !== b.line || a.bore !== b.bore) reason = 'line or bore differs';
    const ref = ({ annotationId, vertex, x, y }: Endpoint): JoinEndpoint => ({ annotationId, vertex, x, y });
    candidates.push({ pageNumber, a: ref(a), b: ref(b), gapMm: ntsGapMm(a, b), reason });
  }
  return { candidates: candidates.sort((a, b) => a.gapMm - b.gapMm || joinKey(a).localeCompare(joinKey(b))), limited: false };
}
