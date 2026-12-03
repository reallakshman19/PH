import { describe, expect, it } from 'vitest';
import type { PdfAnnotation } from '@/core/annotations/types';
import { joinKey, previewNtsJoins, validNtsLimit } from './ntsJoin';
import { parseNtsJoinProject } from './ntsJoinProject';

const pt = (mm: number) => mm * 72 / 25.4;
const pipe = (id: string, x1: number, x2: number, options: Partial<PdfAnnotation> = {}): PdfAnnotation => ({
  id, type: 'perimeter-takeoff', pageNumber: 1,
  rect: { x: Math.min(x1, x2), y: 95, width: Math.abs(x2 - x1), height: 10 },
  data: { isPipeRun: true, coordinateSpace: 'page', points: [x1, 100, x2, 100], branchName: 'TEST-LINE', boreMm: 100 },
  createdAt: 1, updatedAt: 1, ...options,
});
const lead = pipe('a', 0, 40);
const right = (gap: number) => pipe('b', 40 + pt(gap), 100);
const source = 'sha256:' + 'a'.repeat(64);

describe('NTS Auto Join is measured in sheet millimetres', () => {
  it.each([[5.999, true], [6, true], [6.001, false]] as const)('checks a %s mm gap before rounding', (gap, included) => {
    const result = previewNtsJoins([lead, right(gap)], 1, 6, null, []);
    expect(result.candidates).toHaveLength(included ? 1 : 0);
    if (included) {
      expect(result.candidates[0].gapMm).toBeCloseTo(gap, 9);
      expect(result.candidates[0].reason).toBe('ready');
    }
  });
  it('honors any positive finite NTS tolerance without breaking spatial indexing', () => {
    expect(previewNtsJoins([lead, right(4)], 1, 3, null, []).candidates).toHaveLength(0);
    expect(validNtsLimit(6.01)).toBe(true);
    expect(previewNtsJoins([lead, right(7)], 1, 7.001, null, []).candidates).toHaveLength(1);
    expect(previewNtsJoins([lead, right(7.1)], 1, 7, null, []).candidates).toHaveLength(0);
    expect(previewNtsJoins([lead, right(7)], 1, Number.MIN_VALUE, null, []).candidates).toHaveLength(0);
    expect(previewNtsJoins([lead, right(7)], 1, Number.MAX_VALUE, null, []).limited).toBe(false);
    expect(validNtsLimit(Number.POSITIVE_INFINITY)).toBe(false);
    expect(validNtsLimit(0)).toBe(false);
    expect(previewNtsJoins([lead, { ...right(1), pageNumber: 2 }], 1, 6, null, []).candidates).toHaveLength(0);
  });
  it('does not discard competitors outside the loaded selection or re-use a joined endpoint', () => {
    const b = right(5), c = pipe('c', 38, 81);
    const initial = previewNtsJoins([lead, b], 1, 6, ['a', 'b'], []).candidates;
    expect(initial[0].reason).toBe('ready');
    const conflict = previewNtsJoins([lead, b, c], 1, 6, ['a', 'b'], []);
    expect(conflict.candidates.map(j => j.reason)).toEqual(['multiple matches']);
    expect(previewNtsJoins([lead, b], 1, 6, ['a', 'b'], initial).candidates).toHaveLength(0);
  });
  it('holds a parallel run, fitting, and absent or conflicting metadata', () => {
    const b = right(3);
    function reason(other: PdfAnnotation, extra?: PdfAnnotation) {
      return previewNtsJoins(extra ? [lead, other, extra] : [lead, other], 1, 6, null, []).candidates[0]?.reason;
    }
    expect(reason({ ...b, data: { ...b.data, points: [b.data.points![0], 103, 100, 103] } })).toBe('not a straight continuation');
    expect(reason({ ...b, data: { ...b.data, boreMm: undefined } })).toBe('line or bore missing');
    expect(reason({ ...b, data: { ...b.data, boreMm: 150 } })).toBe('line or bore differs');
    expect(reason({ ...b, data: { ...b.data, lineStartCap: 'circle' } })).toBe('protected geometry');
    expect(reason(b, pipe('valve', 42, 45, { type: 'piping-valve' }))).toBe('protected geometry');
    expect(reason(right(0))).toBe('coincident');
  });
  it('finds deterministic matches on a 6,900-vertex sheet and bounds a degenerate cluster', () => {
    const distractors = Array.from({ length: 3448 }, (_, i) => pipe(`x-${i}`, 300 + i * 50, 320 + i * 50));
    const b = right(5), all = [lead, b, ...distractors];
    const result = previewNtsJoins(all, 1, 6, null, []);
    expect(result.limited).toBe(false);
    expect(result.candidates.map(joinKey)).toEqual(
      previewNtsJoins([...all].reverse(), 1, 6, null, []).candidates.map(joinKey),
    );
    expect(result.candidates).toHaveLength(1);
    expect(previewNtsJoins(Array.from({ length: 750 }, (_, i) => pipe(`p-${i}`, 20, 47)), 1, 6, null, []))
      .toEqual({ candidates: [], limited: true });
  });
  it('accepts only page-owned, capped, review-only and non-reused persisted pairs', () => {
    const [join] = previewNtsJoins([lead, right(5)], 1, 6, null, []).candidates;
    const value = { version: 1, basis: 'pdf-sheet-only', sourcePdfSha256: source, joins: [join] };
    expect(parseNtsJoinProject(value, source).joins).toEqual([{ pageNumber: 1, a: join.a, b: join.b }]);
    const [larger] = previewNtsJoins([lead,right(7)],1,8,null,[]).candidates;
    const read=(sheetToleranceMm?:number)=>parseNtsJoinProject({...value,joins:[{...larger,geometryBasis:'canvas-mto',sheetToleranceMm}]},source);
    expect(read(8).joins[0].sheetToleranceMm).toBe(8);
    for (const tolerance of [undefined,6,0,Number.POSITIVE_INFINITY]) expect(()=>read(tolerance)).toThrow('Invalid');
    expect(() => parseNtsJoinProject(value, 'sha256:' + 'b'.repeat(64))).toThrow('different PDF');
    expect(() => parseNtsJoinProject({ ...value, basis: 'physical' }, source)).toThrow('Invalid');
    expect(() => parseNtsJoinProject({ ...value, joins: [join, join] }, source)).toThrow('Invalid');
    expect(() => parseNtsJoinProject({ ...value, joins: [{ ...join, b: { ...join.b, x: 1000 } }] }, source)).toThrow('Invalid');
  });
});
