import type { Point2D } from '../cad-geometry/types';
import { segmentEnvelope, type PathSegment } from '../engineering-canvas/curveIntersections';
import type { RasterAttribution, Route } from './contracts';
import { dist, dot, expandBox, lerp, pointAt, sliceCurveFraction, sliceSourceIntervals, SpatialEnvelopeGrid, sub } from './geometry';

type Range = [number, number];
type Chord = { a: Point2D; b: Point2D; error: number };

const EPS = 1e-7;
// 2 px/pt acquisition and .75 px simplification do not justify a pipe-width
// corridor. This ceiling is a drawing-space comparison tolerance, never mm.
const MAX_RASTER_ALIGNMENT_PT = .6;
const MIN_PARALLEL_COSINE = Math.cos(8 * Math.PI / 180);

function pointSegmentDistance(point: Point2D, a: Point2D, b: Point2D): number {
  const v = sub(b, a), den = dot(v, v);
  return den > EPS ? dist(point, lerp(a, b, Math.max(0, Math.min(1, dot(sub(point, a), v) / den)))) : dist(point, a);
}

/** Conservative native comparison chords. They are not exported or used for CAD edits. */
function boundedChords(curve: PathSegment, budget: number, depth = 0): Chord[] {
  const a = pointAt(curve, 0), b = pointAt(curve, 1);
  if (curve.kind === 'line') return dist(a, b) > EPS ? [{ a, b, error: 0 }] : [];
  let error = Infinity;
  if (curve.kind === 'cubic') {
    error = Math.max(pointSegmentDistance(curve.cubic.p1, a, b), pointSegmentDistance(curve.cubic.p2, a, b));
  } else if (Math.abs(curve.ellipse.sweep) <= Math.PI / 2) {
    const { rx, ry, sweep } = curve.ellipse;
    error = Math.max(rx, ry) * (1 - Math.cos(sweep / 2));
  }
  if (error <= budget && dist(a, b) > EPS) return [{ a, b, error }];
  if (error <= EPS && dist(a, b) <= EPS) return [];
  if (depth >= 10) return []; // retain unmatched evidence; never approximate an unverified match
  return [
    ...boundedChords(sliceCurveFraction(curve, 0, .5), budget, depth + 1),
    ...boundedChords(sliceCurveFraction(curve, .5, 1), budget, depth + 1),
  ];
}

function coverage(line: { a: Point2D; b: Point2D }, chord: Chord, tolerance: number): Range | undefined {
  const v = sub(line.b, line.a), w = sub(chord.b, chord.a);
  const length = Math.hypot(v.x, v.y), chordLength = Math.hypot(w.x, w.y);
  if (length <= EPS || chordLength <= EPS || Math.abs(dot(v, w)) < MIN_PARALLEL_COSINE * length * chordLength) return;
  const signedDistance = (p: Point2D) => {
    const d = sub(p, line.a);
    return (v.x * d.y - v.y * d.x) / length;
  };
  const project = (p: Point2D) => dot(sub(p, line.a), v) / (length * length);
  const a = project(chord.a), b = project(chord.b);
  const lo = Math.max(0, Math.min(a, b)), hi = Math.min(1, Math.max(a, b));
  if (hi - lo <= EPS || Math.abs(b - a) <= EPS) return;
  const d0 = signedDistance(chord.a), d1 = signedDistance(chord.b);
  const deviation = (t: number) => Math.abs(d0 + (d1 - d0) * ((t - a) / (b - a)));
  if (Math.max(deviation(lo), deviation(hi)) + chord.error > tolerance) return;
  return [lo, hi];
}

function complement(covered: Range[]): Range[] {
  const tails: Range[] = [];
  let end = 0;
  for (const [a, b] of covered.sort(([a], [b]) => a - b)) {
    if (a - end > EPS) tails.push([end, a]);
    end = Math.max(end, b);
  }
  if (1 - end > EPS) tails.push([end, 1]);
  return tails;
}

export function sourceOfEngineeringRoute(route: Route): NonNullable<Route['acquisitionSource']> {
  if (route.acquisitionSource) return route.acquisitionSource;
  if (!route.sourceIds.length) return 'authored';
  if (route.kind === 'raster-stroke' || route.sourceIds.every(id => id.startsWith('raster/'))) return 'raster';
  return route.sourceIds.some(id => id.startsWith('raster/')) ? 'mixed' : 'native';
}

/**
 * Native and pixel evidence have separate ownership. Suppress fully covered
 * traces and retain uncovered single-trace intervals, without adding any
 * raster lineage to a native route. Compound raster tails have no parametric
 * ownership map yet: keep them as candidates, with an advisory count.
 */
export function reconcileRasterWithNative(native: readonly Route[], raster: readonly Route[], resolutionPt: number): {
  routes: Route[]; attribution: RasterAttribution;
} {
  const tolerance = Math.min(MAX_RASTER_ALIGNMENT_PT, Math.max(0, Number.isFinite(resolutionPt) ? resolutionPt : 0));
  const attribution: RasterAttribution = {
    nativeCandidates: native.length, rasterCandidates: raster.length, coveredRasterCandidates: 0,
    trimmedRasterCandidates: 0, retainedRasterCandidates: 0, ambiguousRasterCandidates: 0,
  };
  const grid = new SpatialEnvelopeGrid<number>(16);
  native.forEach((route, index) => grid.insert(index, segmentEnvelope(route.curve)));
  const chords = new Map<number, Chord[]>();
  const retained: Route[] = [];
  for (const candidate of raster) {
    const trace = { ...candidate, acquisitionSource: 'raster' as const };
    if (trace.curve.kind !== 'line' || tolerance <= EPS) {
      retained.push(trace);
      attribution.retainedRasterCandidates++;
      continue;
    }
    const line = trace.curve.line;
    const ranges: Range[] = [];
    for (const index of grid.query(expandBox(segmentEnvelope(trace.curve), tolerance))) {
      const primary = native[index];
      if (trace.layer !== undefined && primary.layer !== undefined && trace.layer !== primary.layer) continue;
      let pieces = chords.get(index);
      if (!pieces) {
        pieces = boundedChords(primary.curve, tolerance / 4);
        chords.set(index, pieces);
      }
      for (const chord of pieces) {
        const range = coverage(line, chord, tolerance);
        if (range) ranges.push(range);
      }
    }
    if (!ranges.length) {
      retained.push(trace);
      attribution.retainedRasterCandidates++;
      continue;
    }
    const tails = complement(ranges);
    if (!tails.length) {
      attribution.coveredRasterCandidates++;
      continue;
    }
    if (trace.sourceIntervals?.length !== 1) {
      retained.push(trace);
      attribution.retainedRasterCandidates++;
      attribution.ambiguousRasterCandidates++;
      continue;
    }
    attribution.trimmedRasterCandidates++;
    for (const [lo, hi] of tails) {
      retained.push({
        ...trace,
        id: JSON.stringify([trace.id, 'uncovered', lo, hi]),
        curve: sliceCurveFraction(trace.curve, lo, hi),
        sourceIntervals: sliceSourceIntervals(trace.sourceIntervals, lo, hi),
      });
    }
  }
  return { routes: [...native, ...retained], attribution };
}
