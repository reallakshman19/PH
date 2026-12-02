import { describe, expect, it } from 'vitest';
import type { WriterElementV2, WriterPageViewport } from './types';
import { fitWriterBoxHeight } from './writerAutoHeight';

const box = {
  type: 'richTextBox', rect: { x: 20, y: 400, width: 220, height: 80 },
  style: { padding: 8, borderWidth: 1, zIndex: 1 },
} as WriterElementV2;
const viewport: WriterPageViewport = { pdfWidth: 595, pdfHeight: 842, scale: 1, rotation: 0 };

describe('Writer box auto-height', () => {
  it('grows downward without moving the top or changing the width across viewport zoom levels', () => {
    const expected = { rect: { x: 20, y: 308, width: 220, height: 172 }, overflow: false };
    expect(fitWriterBoxHeight(box, viewport, 150, 0)).toEqual(expected);
    expect(fitWriterBoxHeight(box, { ...viewport, scale: 2 }, 150, 0)).toEqual(expected);
  });

  it('preserves a manual height until content genuinely needs more room', () => {
    expect(fitWriterBoxHeight(box, viewport, 12, 0)?.rect).toBe(box.rect);
  });

  it('caps growth at the blank document margin and marks remaining content as overflow', () => {
    expect(fitWriterBoxHeight({ ...box, type: 'richNote' }, viewport, 1000, 72)).toEqual({
      rect: { x: 20, y: 72, width: 220, height: 408 }, overflow: true,
    });
    expect(fitWriterBoxHeight(box, viewport, 1000, 0)?.rect.y).toBe(0);
  });

  it('does not change callouts, rotated pages, or content with no trustworthy measurement', () => {
    expect(fitWriterBoxHeight({ ...box, type: 'textCallout' }, viewport, 1000, 0)).toBeNull();
    expect(fitWriterBoxHeight(box, { ...viewport, rotation: 90 }, 1000, 0)).toBeNull();
    expect(fitWriterBoxHeight(box, viewport, Number.NaN, 0)).toBeNull();
  });
});
