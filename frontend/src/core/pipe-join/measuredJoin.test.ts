import { describe, expect, it } from 'vitest';
import { applyMeasuredJoins, parseMeasuredJoinSource, previewMeasuredJoins, validModelLimit, type ModelPoint } from './measuredJoin';

const a = { id: 'A', line: 'L-01', boreMm: 100, ends: ['protected', 'open'], points: [[0,0,100], [100,0,100]] };
const b = { id: 'B', line: 'L-01', boreMm: 100, ends: ['open', 'protected'], points: [[125,0,100], [225,0,100]] };
const region = (runs: unknown[] = [a, b], protectedPoints: ModelPoint[] = []) => ({
  schema: 'pdfhub-measured-joins-v1', basis: 'model-xyz', units: 'mm',
  coordinateFrame: 'plant-grid', modelRevision: 'R37', runs, protectedPoints,
});
const review = (runs?: unknown[], protectedPoints?: ModelPoint[], limit = 25) =>
  previewMeasuredJoins(parseMeasuredJoinSource(region(runs, protectedPoints)), limit).candidates;

describe('measured Auto Join', () => {
  it.each([[24.999, true], [25, true], [25.001, false]] as const)('uses unrounded model gap %s mm', (gap, ready) => {
    const rows = review([a, { ...b, points: [[100 + gap,0,100], [250,0,100]] }]);
    expect(rows).toHaveLength(ready ? 1 : 0);
    if (ready) {
      expect(rows[0].reason).toBe('ready');
      expect(rows[0].gapMm).toBeCloseTo(gap, 10);
    }
  });

  it('computes Euclidean XYZ distance, not the plan distance; includes the 15-20-25 boundary', () => {
    const sloped = [{ ...a, points: [[25,0,0], [100,0,100]] },
      { ...b, points: [[115,0,120], [190,0,220]] }];
    expect(review(sloped).map(c => [c.reason, c.gapMm])).toEqual([['ready', 25]]);
    expect(review(sloped, [], 24.99)).toEqual([]);
    expect(review([a, { ...b, points: [[102,0,150], [225,0,150]] }])).toEqual([]);
    expect(review([a, { ...b, points: [[100,0,150], [225,0,150]] }])).toEqual([]);
  });

  it('refuses missing Z, unsupported basis or units, mixed local frames and duplicate identities', () => {
    expect(() => parseMeasuredJoinSource(region([a, { ...b, points: [[125,0], [225,0,100]] }]))).toThrow(/Missing elevation/);
    expect(() => parseMeasuredJoinSource({ ...region(), units: 'in' })).toThrow(/frame/);
    expect(() => parseMeasuredJoinSource({ ...region(), basis: 'pdf-sheet-only' })).toThrow(/frame/);
    expect(() => parseMeasuredJoinSource({ ...region(), coordinateFrame: '' })).toThrow(/frame/);
    expect(() => parseMeasuredJoinSource(region([a, { ...b, coordinateFrame: 'second' }]))).toThrow();
    expect(() => parseMeasuredJoinSource(region([a, { ...b, id: ' A ' }]))).toThrow(/Duplicate/);
    expect(() => parseMeasuredJoinSource(region([a, { ...b, line: '/CUSTOM-1' }]))).toThrow();
  });

  it('does not substitute a fallback model elevation; explicit zero is valid', () => {
    const flat = [a, b].map(run => ({ ...run, points: run.points.map(([x,y]) => [x,y,0]) }));
    expect(review(flat)[0]).toMatchObject({ reason: 'ready', a: { xyzMm: [100,0,0] } });
    expect(validModelLimit(25.001)).toBe(false);
    expect(validModelLimit(0)).toBe(false);
    expect(validModelLimit(0.01)).toBe(true);
  });

  it('holds competing endpoints even when one is on another line', () => {
    const c = { ...b, id: 'C', line: 'OTHER', points: [[110,0,100],[250,0,100]] };
    expect(review([a,b,c]).map(r => r.reason)).toEqual(['multiple matches','multiple matches','multiple matches']);
    expect(review([c,b,a])).toEqual(review([a,b,c]));
  });

  it('holds protected ends, spatial keep-outs, and crossing geometry without an interior vertex', () => {
    expect(review([a,b], [[112,0,100]])[0].reason).toBe('protected geometry');
    const crossing = { ...b, id: 'C', ends: ['connected','protected'], points: [[113,-100,100],[113,100,100]] };
    expect(review([a,b,crossing])[0].reason).toBe('protected geometry');
    expect(review([a,b,{...crossing, points:[[113,-100,150],[113,100,150]]}])[0].reason).toBe('ready');
    const capped = { ...b, id: 'C', ends: ['connected','protected'], points: [[113,0,100],[250,10,100]] };
    expect(review([a,b,capped])[0].reason).toBe('protected geometry');
  });

  it('holds mismatched bore, parallel offset, and coincident endpoints', () => {
    expect(review([a, {...b, boreMm: 80}])[0].reason).toBe('line or bore differs');
    expect(review([a, {...b, points: [[110,6,100],[220,6,100]]}])[0].reason).toBe('not a straight continuation');
    expect(review([a, {...b, points: [[100,0,100],[220,0,100]]}])[0].reason).toBe('already coincident');
  });

  it('applies only checked current eligible connections without moving source vertices or reusing ends', () => {
    const source = parseMeasuredJoinSource(region());
    const [candidate] = previewMeasuredJoins(source, 25).candidates;
    const before = JSON.stringify(source);
    expect(() => applyMeasuredJoins(source, 24.99, [], new Set([candidate.id]))).toThrow(/no longer eligible/);
    expect(() => applyMeasuredJoins(source, 25, [], new Set([candidate.id, 'forged']))).toThrow(/no longer eligible/);
    const applied = applyMeasuredJoins(source, 25, [], new Set([candidate.id]));
    expect(applied).toEqual([{ ...candidate, toleranceMm: 25 }]);
    expect(previewMeasuredJoins(source, 25, applied).candidates).toEqual([]);
    expect(() => applyMeasuredJoins(source, 25, applied, new Set([candidate.id]))).toThrow();
    expect(JSON.stringify(source)).toBe(before);
  });

  it('fails the entire review rather than silently truncating a crowded model', () => {
    const source = parseMeasuredJoinSource(region(Array.from({length: 80}, (_, i) => ({
      ...a, id: `R${i}`, points: [[-100,0,0], [i/100,0,0]],
    }))));
    expect(previewMeasuredJoins(source, 25)).toEqual({ candidates: [], limited: true });
  });
});
