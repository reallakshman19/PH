import { describe, expect, it } from 'vitest';
import { buildAppearancePatch, prepareAppearanceData, resolveAppearance } from './appearance';
import type { PdfAnnotation, AnnotationData } from './types';
const a = (type: PdfAnnotation['type'], data: AnnotationData = {}): PdfAnnotation =>
  ({ id: type, type, pageNumber: 1, rect: { x: 10, y: 20, width: 40, height: 50 }, createdAt: 1, updatedAt: 1, data });

describe('annotation appearance', () => {
  it('resolves actual highlight and line preview defaults', () => {
    expect(resolveAppearance(a('highlight'))).toMatchObject({ backgroundColor: '#FFFF00', opacity: 0.35 });
    expect(resolveAppearance(a('line'))).toMatchObject({ borderColor: '#111827', borderWidth: 2, lineEndCap: 'none' });
  });
  it('copies only compatible visual fields and keeps transparent/zero values', () => {
    const source = a('shape-rect', { backgroundColor: 'transparent', borderColor: '#ff0000', borderWidth: 0, opacity: 0 });
    const target = a('line', { text: 'keep', points: [1, 2, 3, 4], borderColor: '#000000' });
    const patch = buildAppearancePatch(source, target);
    expect(patch).toEqual({ borderColor: '#ff0000', borderWidth: 0, opacity: 0, borderStyle: 'solid' });
    expect(prepareAppearanceData(target, patch)).toMatchObject({ text: 'keep', points: [1, 2, 3, 4], borderColor: '#ff0000' });
    expect(buildAppearancePatch(source, a('shape-ellipse')).backgroundColor).toBe('transparent');
  });
  it('uses canonical aliases and keeps existing legacy fields synchronized', () => {
    const target = a('line', { borderColor: '#111111', strokeColor: '#222222', strokeWidth: 7 });
    expect(resolveAppearance(target).borderColor).toBe('#111111');
    expect(prepareAppearanceData(target, { stroke: '#333333', strokeWidth: 0 })).toMatchObject({
      borderColor: '#333333', strokeColor: '#333333', borderWidth: 0, strokeWidth: 0,
    });
  });
  it('does not copy source geometry, text, identity or lock state', () => {
    const target = a('callout', { text: 'destination', anchor: { x: 1, y: 2 }, leaders: [{ id: 'branch', anchor: { x: 3, y: 4 } }] });
    expect(prepareAppearanceData(target, { text: 'source', anchor: { x: 8, y: 9 }, leaders: [], locked: true })).toBeUndefined();
    expect(prepareAppearanceData(a('line', { locked: true }), { borderColor: '#ff0000' })).toBeUndefined();
  });
  it('does not treat note icon color as shape fill or assign a transparent highlight', () => {
    expect(buildAppearancePatch(a('sticky-note'), a('shape-rect')).backgroundColor).toBeUndefined();
    expect(buildAppearancePatch(a('shape-rect'), a('highlight')).backgroundColor).toBeUndefined();
  });
  it('changes app callout arrowheads and text-run formatting without copying any geometry or text', () => {
    const target = a('callout', { text: 'Keep me', fontSize: 10,
      calloutTextRuns: [{ text: 'Keep ', face: 'sans', fontSize: 10 }, { text: 'me', face: 'serif', fontSize: 12 }],
      leaders: [{ id: 'a', anchor: { x: 1, y: 2 }, knee: { x: 3, y: 4 }, arrowHead: 'open' },
        { id: 'b', anchor: { x: 5, y: 6 }, arrowHead: 'open' }] });
    const result = prepareAppearanceData(target, { arrowHead: 'filled', fontSize: 18 });
    expect(result?.leaders).toEqual(target.data.leaders?.map(branch => ({ ...branch, arrowHead: 'filled' })));
    expect(result?.calloutTextRuns).toEqual([{ text: 'Keep ', face: 'sans', fontSize: 18 }, { text: 'me', face: 'serif', fontSize: 18 }]);
    expect(result?.text).toBe('Keep me');
  });
  it('preserves protected artwork and ignores no-op changes', () => {
    const stamp = a('stamp', { hasCustomAppearance: true, nativeStampAppearanceKind: 'imported' });
    expect(resolveAppearance(stamp)).toEqual({});
    expect(prepareAppearanceData(stamp, { backgroundColor: '#00ff00' })).toBeUndefined();
    expect(prepareAppearanceData(a('line', { borderColor: '#ff0000' }), { borderColor: '#ff0000' })).toBeUndefined();
  });
});
