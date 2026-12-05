import type { Point2D } from '../cad-geometry/types';
import { circumcircle3Points } from '../cad-geometry/arcFitting';
import type { CurvePiece, RegionProfile } from './contracts';
import { dist, dot, expandBox, mergeIntervals, SpatialEnvelopeGrid, sub } from './geometry';

const angle = (a: Point2D, b: Point2D) => Math.atan2(a.x * b.y - a.y * b.x, dot(a, b));

function orientChainLines(pieces: readonly CurvePiece[], edges: ReadonlyMap<number, number[]>, startIdx: number): CurvePiece[] {
  const ordered: { index: number; flip: boolean }[] = [];
  const lineOf = (idx: number) => {
    const c = pieces[idx].curve;
    if (c.kind !== 'line') throw Error('Expected line');
    return c.line;
  };
  let curr = startIdx;
  let prev = -1;
  const first = lineOf(curr);
  const adj0 = edges.get(curr) ?? [];
  let flipFirst = false;
  if (adj0.length === 1) {
    const nxt = lineOf(adj0[0]);
    const da = Math.min(dist(first.a, nxt.a), dist(first.a, nxt.b));
    const db = Math.min(dist(first.b, nxt.a), dist(first.b, nxt.b));
    if (da < db) flipFirst = true;
  }
  let endPt = flipFirst ? first.a : first.b;
  ordered.push({ index: curr, flip: flipFirst });
  const visited = new Set<number>([curr]);
  while (true) {
    const neighbors = (edges.get(curr) ?? []).filter((n) => n !== prev && !visited.has(n));
    if (!neighbors.length) break;
    // Pick neighbor whose endpoint is closer to endPt.
    let bestIdx = neighbors[0];
    let bestD = Infinity;
    let bestFlip = false;
    for (const n of neighbors) {
      const nl = lineOf(n);
      const d0 = dist(endPt, nl.a);
      const d1 = dist(endPt, nl.b);
      if (d0 <= d1 && d0 < bestD) {
        bestD = d0;
        bestIdx = n;
        bestFlip = false;
      } else if (d1 < d0 && d1 < bestD) {
        bestD = d1;
        bestIdx = n;
        bestFlip = true;
      }
    }
    visited.add(bestIdx);
    const nl = lineOf(bestIdx);
    endPt = bestFlip ? nl.a : nl.b;
    ordered.push({ index: bestIdx, flip: bestFlip });
    prev = curr;
    curr = bestIdx;
  }
  return ordered.map(({ index, flip }) => {
    const p = pieces[index];
    if (!flip || p.curve.kind !== 'line') return p;
    return { ...p, curve: { kind: 'line', line: { a: p.curve.line.b, b: p.curve.line.a } } };
  });
}

function fitArcRun(run: readonly CurvePiece[], profile: RegionProfile): CurvePiece | null {
  if (run.length < 4) return null;
  const lines = run.flatMap((p) => (p.curve.kind === 'line' ? [p.curve.line] : []));
  if (lines.length !== run.length) return null;
  if (lines.some((l, i) => i > 0 && dist(lines[i - 1].b, l.a) > Math.max(1e-5, profile.tolerancePt))) return null;
  const points = [lines[0].a, ...lines.map((l) => l.b)];
  const lengths = lines.map((l) => dist(l.a, l.b)).sort((a, b) => a - b);
  const median = lengths[Math.floor(lengths.length / 2)];
  if (median < 1e-7 || lengths[lengths.length - 1] > median * 2 || lengths[0] < median * 0.4) return null;
  const turns = lines.slice(1).map((l, i) => angle(sub(lines[i].b, lines[i].a), sub(l.b, l.a)));
  const total = turns.reduce((a, b) => a + b, 0);
  if (
    Math.abs(total) < (15 * Math.PI) / 180 ||
    turns.some((t) => Math.abs(t) > (35 * Math.PI) / 180 || t * Math.sign(total) < -0.03)
  ) {
    return null;
  }
  const first = points[0];
  const last = points[points.length - 1];
  // Shift to local coordinates before fitting to avoid cancellation on large sheets.
  const fitted = circumcircle3Points({ x: 0, y: 0 }, sub(points[Math.floor(points.length / 2)], first), sub(last, first));
  if (!fitted) return null;
  const center = { x: fitted.center.x + first.x, y: fitted.center.y + first.y };
  const r = fitted.radius;
  const error = Math.max(...points.map((p) => Math.abs(dist(p, center) - r)));
  const sweep = points.slice(1).reduce((s, p, i) => s + angle(sub(points[i], center), sub(p, center)), 0);
  if (
    error > Math.min(profile.tolerancePt, median * 0.25) ||
    Math.abs(sweep) > Math.PI * 1.001 ||
    Math.abs(sweep) < (20 * Math.PI) / 180
  ) {
    return null;
  }
  const memberIntervals = mergeIntervals(run.flatMap((p) => p.memberIntervals ?? (p.interval ? [p.interval] : [])));
  return {
    ...run[0],
    id: JSON.stringify(['chord-arc', ...run.map((p) => p.id)]),
    memberIds: run.flatMap((p) => p.memberIds ?? [p.id]),
    ...(memberIntervals.length ? { memberIntervals } : {}),
    curve: {
      kind: 'ellipse',
      ellipse: {
        center,
        rx: r,
        ry: r,
        rotation: 0,
        start: Math.atan2(first.y - center.y, first.x - center.x),
        sweep,
      },
    },
  };
}

function extractArcsFromChain(chain: readonly CurvePiece[], profile: RegionProfile): CurvePiece[] {
  if (chain.length < 4) return [...chain];
  // First attempt full-chain fit for pure single-arc chains.
  const direct = fitArcRun(chain, profile);
  if (direct) return [direct];

  // Partition at sharp turns, curvature sign reversals, flat segments, or >2.2x chord jumps.
  const lines = chain.map((p) => (p.curve.kind === 'line' ? p.curve.line : null));
  if (lines.some((l) => !l)) return [...chain];
  const validLines = lines as { a: Point2D; b: Point2D }[];
  const lens = validLines.map((l) => dist(l.a, l.b));
  const out: CurvePiece[] = [];

  let i = 0;
  while (i < chain.length) {
    let runEnd = i;
    let sign = 0;
    while (runEnd + 1 < chain.length) {
      const a = validLines[runEnd];
      const b = validLines[runEnd + 1];
      if (dist(a.b, b.a) > Math.max(1e-5, profile.tolerancePt)) break;
      const ratio = Math.max(lens[runEnd], lens[runEnd + 1]) / Math.max(1e-9, Math.min(lens[runEnd], lens[runEnd + 1]));
      if (ratio > 2.2) break;
      const t = angle(sub(a.b, a.a), sub(b.b, b.a));
      if (Math.abs(t) > (35 * Math.PI) / 180 || Math.abs(t) < (0.8 * Math.PI) / 180) break;
      const tSign = Math.sign(t);
      if (sign === 0) sign = tSign;
      else if (t * sign < -0.03) break;
      runEnd++;
    }
    const spanLen = runEnd - i + 1;
    if (spanLen >= 4) {
      let fitted: CurvePiece | null = null;
      let consumedEnd = runEnd;
      // If >180 deg curve spans >8 chords, split evenly or trim end until single <=180 deg arc fits.
      for (let hi = runEnd; hi >= i + 3; hi--) {
        const cand = fitArcRun(chain.slice(i, hi + 1), profile);
        if (cand) {
          fitted = cand;
          consumedEnd = hi;
          break;
        }
      }
      if (fitted) {
        out.push(fitted);
        i = consumedEnd + 1;
        continue;
      }
    }
    out.push(chain[i]);
    i++;
  }
  return out;
}

/** Reconstitutes sampled circular arcs across a single PDF path or consecutive same-style
 * open paths without smoothing sharp corners or branch junctions. Retains constituent IDs & intervals. */
export function consolidateChordArcs(pieces: readonly CurvePiece[], profile: RegionProfile): CurvePiece[] {
  const linePieces: CurvePiece[] = [];
  const passthrough: CurvePiece[] = [];
  for (const p of pieces) {
    if (p.curve.kind === 'line' && !p.closed && !p.clipped && !p.dashed) linePieces.push(p);
    else passthrough.push(p);
  }
  if (linePieces.length < 4) return [...pieces];

  const tol = Math.max(1e-5, profile.tolerancePt);
  type EndRef = { idx: number; pt: Point2D };
  const grid = new SpatialEnvelopeGrid<EndRef>(Math.max(4, tol * 4));
  linePieces.forEach((p, idx) => {
    if (p.curve.kind !== 'line') return;
    grid.insert({ idx, pt: p.curve.line.a }, { x: p.curve.line.a.x, y: p.curve.line.a.y, width: 0, height: 0 });
    grid.insert({ idx, pt: p.curve.line.b }, { x: p.curve.line.b.x, y: p.curve.line.b.y, width: 0, height: 0 });
  });

  const compatibleStyle = (a: CurvePiece, b: CurvePiece) =>
    a.paint === b.paint &&
    a.layer === b.layer &&
    Math.abs(a.strokeWidth - b.strokeWidth) <= Math.max(0.05, 0.05 * Math.max(a.strokeWidth, b.strokeWidth)) &&
    (a.pathId === b.pathId || a.style === b.style);

  const adj = new Map<number, number[]>();
  const addEdge = (u: number, v: number) => {
    const a = adj.get(u) ?? [];
    if (!a.includes(v)) a.push(v);
    adj.set(u, a);
    const b = adj.get(v) ?? [];
    if (!b.includes(u)) b.push(u);
    adj.set(v, b);
  };

  for (let i = 0; i < linePieces.length; i++) {
    const p = linePieces[i];
    if (p.curve.kind !== 'line') continue;
    for (const pt of [p.curve.line.a, p.curve.line.b]) {
      const hits = grid.query(expandBox({ x: pt.x, y: pt.y, width: 0, height: 0 }, tol))
        .filter((h) => h.idx !== i && dist(h.pt, pt) <= tol);
      // Link only clean degree-2 continuations (not T/cross branches).
      const uniquePieces = new Set(hits.map((h) => h.idx));
      if (uniquePieces.size === 1) {
        const j = [...uniquePieces][0];
        if (j > i && compatibleStyle(p, linePieces[j])) {
          const otherPt = hits[0].pt;
          const reverseHits = grid
            .query(expandBox({ x: otherPt.x, y: otherPt.y, width: 0, height: 0 }, tol))
            .filter((h) => h.idx !== j && dist(h.pt, otherPt) <= tol);
          if (new Set(reverseHits.map((h) => h.idx)).size === 1) {
            addEdge(i, j);
          }
        }
      }
    }
  }

  const seen = new Set<number>();
  const out: CurvePiece[] = [...passthrough];
  for (let i = 0; i < linePieces.length; i++) {
    if (seen.has(i)) continue;
    const comp: number[] = [];
    const queue = [i];
    seen.add(i);
    for (let k = 0; k < queue.length; k++) {
      const curr = queue[k];
      comp.push(curr);
      for (const next of adj.get(curr) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    if (comp.length < 4) {
      out.push(...comp.map((idx) => linePieces[idx]));
      continue;
    }
    const endpoints = comp.filter((idx) => (adj.get(idx)?.length ?? 0) === 1);
    const startIdx = endpoints[0] ?? comp[0];
    const chain = orientChainLines(linePieces, adj, startIdx);
    out.push(...extractArcsFromChain(chain, profile));
  }
  return out;
}
