import { describe, expect, it } from 'vitest';
import { readAppearancePreferences, sanitizeAppearanceSnapshot } from './toolPreferences';
import { planPropertyReplacements, summarizeAppearance } from './appearanceQueries';
import type { PdfAnnotation } from './types';
const line = (id: string, color: string, locked = false): PdfAnnotation => ({ id, pageNumber: 1, type: 'line', rect: { x: 1, y: 1, width: 10, height: 10 }, createdAt: 1, updatedAt: 1, data: { borderColor: color, borderWidth: 2, locked, points: [0, 0, 10, 10] } });
describe('persistent appearance preferences and rules', () => {
  it('sanitizes persisted appearance without content, geometry or lock fields', () => {
    expect(sanitizeAppearanceSnapshot({ type: 'line', properties: { borderColor: '#ABCDEF', borderWidth: 0, text: 'do not copy', locked: true, points: [1, 2] } })).toEqual({ type: 'line', properties: { borderColor: '#abcdef', borderWidth: 0 } });
    expect(readAppearancePreferences({ matchFields: ['borderColor', 'text', 'borderColor'], scope: 'document', sameType: false }).matchFields).toEqual(['borderColor']);
  });
  it('uses original values and combines changes into one patch per destination', () => {
    const items = [line('a', '#ff0000'), line('b', '#0000ff'), line('c', '#ff0000', true)];
    expect(planPropertyReplacements(items, { kind: 'document' }, [
      { field: 'borderColor', find: '#ff0000', replace: '#0000ff' },
      { field: 'borderColor', find: '#0000ff', replace: '#00ff00' },
      { field: 'borderWidth', find: '2', replace: '3' },
    ])).toEqual([{ id: 'a', patch: { borderColor: '#0000ff', borderWidth: 3 } }, { id: 'b', patch: { borderColor: '#00ff00', borderWidth: 3 } }]);
    expect(summarizeAppearance(items).get('borderColor')).toMatchObject({ mixed: true, count: 3 });
  });
});
