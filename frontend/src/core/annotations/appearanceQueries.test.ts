import { describe, expect, it } from 'vitest';
import { captureAppearance } from './appearance';
import { findSimilar, planAppearanceTransfer, planPropertyReplacement, summarizeBulkAppearance } from './appearanceQueries';
import type { PdfAnnotation } from './types';
const a = (id: string, type: PdfAnnotation['type'], pageNumber: number, data: PdfAnnotation['data']): PdfAnnotation =>
  ({ id, type, pageNumber, rect: { x: 1, y: 2, width: 30, height: 40 }, createdAt: 1, updatedAt: 1, data });
const source = a('source', 'shape-rect', 1, { borderColor: '#AA0000', borderWidth: 2, text: 'not style' });
const line = a('line', 'line', 2, { borderColor: '#aa0000', points: [1, 2, 3, 4] });
const locked = a('locked', 'shape-rect', 2, { borderColor: '#aa0000', locked: true });
describe('appearance queries', () => {
  it('selects across pages with configurable type and colour', () => {
    expect(findSimilar([source, line, locked], { kind: 'document' }, captureAppearance(source), { fields: ['borderColor'], sameType: false }).map(a => a.id)).toEqual(['source', 'line', 'locked']);
    expect(findSimilar([source, line, locked], { kind: 'range', from: 2, to: 2 }, captureAppearance(source), { fields: ['borderColor'], sameType: true }).map(a => a.id)).toEqual(['locked']);
  });
  it('replaces only matching compatible unlocked objects and rejects invalid values', () => {
    const scope = { kind: 'document' } as const;
    expect(planPropertyReplacement([source, line, locked], scope, captureAppearance(source), 'borderColor', '#123456', false)).toEqual([
      { id: 'source', patch: { borderColor: '#123456' } }, { id: 'line', patch: { borderColor: '#123456' } },
    ]);
    expect(planPropertyReplacement([source], scope, captureAppearance(source), 'borderColor', 'invalid', false)).toEqual([]);
  });
  it('derives common properties from the whole selection and separates colour roles', () => {
    const highlight = a('h','highlight',1,{backgroundColor:'#ffff00',opacity:0.5});
    const rect = a('r','shape-rect',1,{backgroundColor:'#ffffff',opacity:1,borderColor:'#112233'});
    const arrow = a('a','arrow',1,{borderColor:'#445566',opacity:1});
    const summary = summarizeBulkAppearance([highlight,rect,arrow]);
    expect(summary.find(f => f.field === 'opacity')).toMatchObject({ids:['h','r','a'],mixed:true});
    expect(summary.find(f => f.label === 'Fill colour')?.ids).toEqual(['r']);
    expect(summary.find(f => f.label === 'Highlight colour')?.ids).toEqual(['h']);
    expect(summary.find(f => f.field === 'borderColor')).toMatchObject({ids:['r','a'],mixed:true});
    expect(summarizeBulkAppearance([arrow,rect,highlight]).map(f=>f.key)).toEqual(summary.map(f=>f.key));
  });

  it('captures appearance without copying source content or geometry', () => {
    const snapshot = captureAppearance(source);
    expect(snapshot.properties.text).toBeUndefined();
    expect(planAppearanceTransfer(snapshot, [line], ['borderWidth'])).toEqual([{ id: 'line', patch: { borderWidth: 2 } }]);
  });
});
