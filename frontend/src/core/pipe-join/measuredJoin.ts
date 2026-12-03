/** Model-space only. Deliberately has no PDF, annotation or display-coordinate adapter. */
export const MAX_MODEL_GAP_MM = 25;
export const MAX_MODEL_FILE_BYTES = 2 * 1024 * 1024;
const MAX_VERTICES = 20_000;
const MAX_COMPARISONS = 300_000;
const MAX_BRIDGE_COMPARISONS = 1_000_000;
const MAX_CANDIDATES = 512;
const DIRECTION_COS = Math.cos(8 * Math.PI / 180);
const COINCIDENT_MM = 1e-6;

export type ModelPoint = readonly [number, number, number];
type EndState = 'open' | 'connected' | 'protected';
type Run = {
  readonly id: string; readonly line: string; readonly boreMm: number;
  readonly ends: readonly [EndState, EndState];
  readonly points: readonly ModelPoint[];
};
export interface MeasuredJoinSource {
  readonly schema: 'pdfhub-measured-joins-v1';
  readonly basis: 'model-xyz';
  readonly units: 'mm';
  readonly coordinateFrame: string;
  readonly modelRevision: string;
  readonly runs: readonly Run[];
  readonly protectedPoints: readonly ModelPoint[];
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const only = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).every(key => keys.includes(key));
const label = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 160 && !Array.from(v).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const point = (v: unknown): v is ModelPoint => Array.isArray(v) && v.length === 3
  && v.every(n => number(n) && Math.abs(n) <= 1e9);
const endState = (v: unknown): v is EndState => v === 'open' || v === 'connected' || v === 'protected';
const delta = (a: ModelPoint, b: ModelPoint): ModelPoint => [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
const length = (v: ModelPoint) => Math.hypot(...v);
const dot = (a: ModelPoint, b: ModelPoint) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalize = (v: ModelPoint, by: number): ModelPoint => [v[0] / by, v[1] / by, v[2] / by];

export function parseMeasuredJoinSource(input: unknown): MeasuredJoinSource {
  if (!object(input) || !only(input, ['schema', 'basis', 'units', 'coordinateFrame', 'modelRevision', 'runs', 'protectedPoints']) || input.schema !== 'pdfhub-measured-joins-v1' || input.basis !== 'model-xyz'
    || input.units !== 'mm' || !label(input.coordinateFrame) || !label(input.modelRevision)
    || !Array.isArray(input.runs) || !input.runs.length
    || !Array.isArray(input.protectedPoints) || !input.protectedPoints.every(point)) {
    throw new Error('Supply a measured-join model with one coordinate frame, revision, explicit XYZ in mm and a protected-points list.');
  }
  let total = input.protectedPoints.length;
  const ids = new Set<string>();
  const runs: Run[] = input.runs.map((run: unknown) => {
    if (!object(run) || !only(run, ['id', 'line', 'boreMm', 'ends', 'points']) || !label(run.id) || !label(run.line) || /^\/CUSTOM/i.test(run.line.trim())
      || !number(run.boreMm) || run.boreMm <= 0 || !Array.isArray(run.ends) || run.ends.length !== 2
      || !endState(run.ends[0]) || !endState(run.ends[1]) || !Array.isArray(run.points)
      || run.points.length < 2 || !run.points.every(point)) {
      throw new Error('Every run needs a unique ID, line tag, bore, two end states and complete XYZ vertices in mm. Missing elevation is not zero.');
    }
    const id = run.id.trim();
    if (ids.has(id)) throw new Error('Duplicate run ID in model.');
    ids.add(id);
    total += run.points.length;
    if (total > MAX_VERTICES) throw new Error('Model is too large. Supply a smaller complete review region.');
    return {
      id, line: run.line.trim().toUpperCase(), boreMm: run.boreMm,
      ends: [run.ends[0], run.ends[1]], points: run.points,
    };
  });
  return {
    schema: input.schema, basis: input.basis, units: input.units,
    coordinateFrame: input.coordinateFrame.trim(), modelRevision: input.modelRevision.trim(),
    runs, protectedPoints: input.protectedPoints,
  };
}

export type ModelEndpoint = {
  readonly runId: string; readonly end: 'start' | 'end';
  readonly xyzMm: ModelPoint; readonly line: string; readonly boreMm: number;
};
type Reason = 'ready' | 'already coincident' | 'multiple matches' | 'protected geometry'
  | 'not a straight continuation' | 'line or bore differs';
export type ModelJoinCandidate = {
  readonly id: string; readonly a: ModelEndpoint; readonly b: ModelEndpoint;
  readonly gapMm: number; readonly reason: Reason;
};
type Station = { xyz: ModelPoint; runId?: string; endpoint?: ModelEndpoint; outward?: ModelPoint };
const endpointId = (e: ModelEndpoint) => JSON.stringify([e.runId, e.end]);
export const validModelLimit = (mm: number) => Number.isFinite(mm) && mm >= 0.01 && mm <= MAX_MODEL_GAP_MM;

export function previewMeasuredJoins(source: MeasuredJoinSource, toleranceMm: number, applied: readonly ModelJoinCandidate[] = []) {
  if (!validModelLimit(toleranceMm)) throw new Error('Model tolerance must be from 0.01 to 25 mm.');
  const used = new Set(applied.flatMap(c => [endpointId(c.a), endpointId(c.b)]));
  const cell = (xyz: ModelPoint) => xyz.map(v => Math.floor(v / toleranceMm));
  const grid = new Map<string, Station[]>();
  const open: Array<Station & { endpoint: ModelEndpoint; outward: ModelPoint }> = [];
  const add = (s: Station) => {
    const key = cell(s.xyz).join(',');
    const bucket = grid.get(key);
    if (bucket) bucket.push(s); else grid.set(key, [s]);
  };
  source.protectedPoints.forEach(xyz => add({ xyz }));
  for (const run of source.runs) {
    const last = run.points.length - 1;
    const loop = length(delta(run.points[0], run.points[last])) <= COINCIDENT_MM;
    run.points.forEach((xyz, index) => {
      const end = index === 0 ? 'start' : index === last ? 'end' : undefined;
      if (end && !loop && run.ends[end === 'start' ? 0 : 1] === 'open') {
        const endpoint: ModelEndpoint = { runId: run.id, end, xyzMm: xyz, line: run.line, boreMm: run.boreMm };
        const d = delta(run.points[index === 0 ? 1 : last - 1], xyz);
        const len = length(d);
        if (len > COINCIDENT_MM && !used.has(endpointId(endpoint))) {
          const s = { xyz, runId: run.id, endpoint, outward: normalize(d, len) };
          open.push(s); add(s); return;
        }
      }
      // Interior vertices and connected/protected/used ends can block but never join.
      add({ xyz, runId: run.id });
    });
  }

  const neighbors = new Map<string, { open: number; blocked: boolean }>();
  const pairs: ModelJoinCandidate[] = [];
  let compared = 0;
  const limited = { candidates: [] as ModelJoinCandidate[], limited: true };
  for (const a of open) {
    const id = endpointId(a.endpoint);
    const count = { open: 0, blocked: false };
    neighbors.set(id, count);
    const [x, y, z] = cell(a.xyz);
    for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) for (let k = z - 1; k <= z + 1; k++) {
      for (const b of grid.get(`${i},${j},${k}`) ?? []) {
        if (++compared > MAX_COMPARISONS) return limited;
        if (a.runId === b.runId) continue;
        const d = delta(a.xyz, b.xyz), gapMm = length(d);
        if (gapMm > toleranceMm) continue;
        if (!b.endpoint || !b.outward) { count.blocked = true; continue; }
        count.open++;
        if (id >= endpointId(b.endpoint)) continue;
        if (pairs.length >= MAX_CANDIDATES) return limited;
        const direction = gapMm > COINCIDENT_MM ? normalize(d, gapMm) : null;
        let reason: Reason = 'ready';
        if (!direction) reason = 'already coincident';
        else if (dot(a.outward, direction) < DIRECTION_COS || -dot(b.outward, direction) < DIRECTION_COS) reason = 'not a straight continuation';
        else if (a.endpoint.line !== b.endpoint.line || a.endpoint.boreMm !== b.endpoint.boreMm) reason = 'line or bore differs';
        pairs.push({ id: JSON.stringify([id, endpointId(b.endpoint)]), a: a.endpoint, b: b.endpoint, gapMm, reason });
      }
    }
  }

  let bridgeComparisons = 0;
  let bridgeLimited = false;
  const candidates = pairs.map(pair => {
    if (pair.reason === 'already coincident') return pair;
    const a = neighbors.get(endpointId(pair.a))!, b = neighbors.get(endpointId(pair.b))!;
    const reason: Reason = a.blocked || b.blocked ? 'protected geometry'
      : a.open !== 1 || b.open !== 1 ? 'multiple matches' : pair.reason;
    if (reason !== 'ready' || bridgeLimited) return { ...pair, reason };
    const ends = [pair.a, pair.b];
    for (const run of source.runs) {
      const own = ends.find(end => end.runId === run.id);
      const skip = own ? (own.end === 'start' ? 1 : run.points.length - 1) : -1;
      for (let i = 1; i < run.points.length; i++) {
        if (++bridgeComparisons > MAX_BRIDGE_COMPARISONS) { bridgeLimited = true; return pair; }
        if (i !== skip && mayCrossBridge(run.points[i - 1], run.points[i], pair.a.xyzMm, pair.b.xyzMm)) {
          return { ...pair, reason: 'protected geometry' as const };
        }
      }
    }
    return pair;
  }).sort((a, b) => a.gapMm - b.gapMm || a.id.localeCompare(b.id));
  return bridgeLimited ? limited : { candidates, limited: false };
}

// Conservative slab test: a non-incident segment through the bridge's 3D
// bounding box is held for review, even if exact centre lines might not touch.
function mayCrossBridge(start: ModelPoint, end: ModelPoint, a: ModelPoint, b: ModelPoint) {
  let enter = 0, exit = 1;
  for (let axis = 0; axis < 3; axis++) {
    const lo = Math.min(a[axis], b[axis]) - COINCIDENT_MM;
    const hi = Math.max(a[axis], b[axis]) + COINCIDENT_MM;
    const d = end[axis] - start[axis];
    if (d === 0) {
      if (start[axis] < lo || start[axis] > hi) return false;
      continue;
    }
    const t0 = (lo - start[axis]) / d, t1 = (hi - start[axis]) / d;
    enter = Math.max(enter, Math.min(t0, t1));
    exit = Math.min(exit, Math.max(t0, t1));
    if (enter > exit) return false;
  }
  return true;
}

export type RecordedModelJoin = ModelJoinCandidate & { readonly toleranceMm: number };
export function applyMeasuredJoins(
  source: MeasuredJoinSource, toleranceMm: number, applied: readonly RecordedModelJoin[], checked: ReadonlySet<string>,
): readonly RecordedModelJoin[] {
  const { candidates, limited } = previewMeasuredJoins(source, toleranceMm, applied);
  const approved = candidates.filter(c => checked.has(c.id) && c.reason === 'ready');
  if (limited || !checked.size || approved.length !== checked.size || applied.length + approved.length > MAX_CANDIDATES) {
    throw new Error('Checked joins are no longer eligible or the review has reached its limit. Preview again.');
  }
  return [...applied, ...approved.map(c => ({ ...c, toleranceMm }))];
}
