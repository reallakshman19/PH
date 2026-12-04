import { describe, expect, it } from 'vitest';
import { correctionRect } from './commitExistingTextDraft';
import { buildExistingTextSpan } from './model';

describe('editable correction placement', () => {
  const span = buildExistingTextSpan({ pageId: 'p', pageIndex: 0, revisionId: 'r' }, {
    sourceIndex: 0, text: 'Label', width: 45, height: 12, transform: [12, 0, 0, 12, 40, 100],
    hasEol: true, direction: 'ltr', fontName: 'Helvetica',
  });
  it('places a correction below the original baseline where possible', () => {
    const rect = correctionRect(span, 'Updated label', { width: 600, height: 800 });
    expect(rect.y + rect.height).toBeLessThan(span.originPt.y);
  });
  it('keeps the correction within page bounds and grows for multiple lines', () => {
    const rect = correctionRect(span, 'First\nSecond\nThird', { width: 120, height: 130 });
    expect(rect.x + rect.width).toBeLessThanOrEqual(120);
    expect(rect.y + rect.height).toBeLessThanOrEqual(130);
    expect(rect.height).toBeGreaterThan(28);
  });
});
