import { describe, expect, it } from 'vitest';
import { createOcrRegion } from '../ocrRegionModel';
import { addNumericQueueEntry, nextPendingNumericEntry, numericSourceAnchor, recordNumericQueueDecision, type NumericQueueEntry } from './numericReviewQueue';

const bbox = { x: 1, y: 2, width: 11, height: 10 };
function makeEntry(id: string): NumericQueueEntry {
  const region = createOcrRegion({ id, documentFingerprint: 'scan', pageIndex: 0, bbox, mode: 'text' });
  return {
    anchor: numericSourceAnchor(region, 'page'),
    bytes: new Uint8Array([1, 2]),
    review: { tesseract: '0.7m', alternative: '-0.7 m', outcome: 'additional' },
  };
}

describe('numeric review queue', () => {
  it('keeps exactly one entry per source, with separately owned original pixels', () => {
    const source = makeEntry('a');
    const entries = addNumericQueueEntry([], source);
    source.bytes[0] = 9;
    expect(entries[0].bytes).toEqual(new Uint8Array([1, 2]));
    expect(addNumericQueueEntry(entries, source)).toBe(entries);
  });

  it('binds a crop to both its PDF box and its stable page', () => {
    const region = createOcrRegion({ id: 'a', documentFingerprint: 'scan', pageIndex: 0, bbox, mode: 'text' });
    expect(numericSourceAnchor(region, 'one')).not.toEqual(numericSourceAnchor(region, 'two'));
    expect(numericSourceAnchor(region, 'one')).not.toEqual(numericSourceAnchor({ ...region, bbox: { ...bbox, x: 4 } }, 'one'));
  });

  it('rotates a skipped item, confirms an exact candidate, and retains the original readings', () => {
    const first = makeEntry('a');
    const next = makeEntry('b');
    expect(nextPendingNumericEntry([first, next], first.anchor.key)).toBe(next);
    expect(nextPendingNumericEntry([first, next], next.anchor.key)).toBe(first);
    const done = recordNumericQueueDecision([first, next], first.anchor.key, 'second-opinion');
    expect(done[0]).toMatchObject({
      review: first.review,
      decision: { value: '-0.7 m', source: 'second-opinion' },
    });
    expect(recordNumericQueueDecision(done, first.anchor.key, 'manual', '0.7 m')).toEqual(done);
    expect(nextPendingNumericEntry(done, first.anchor.key, true)).toBe(next);
    expect(nextPendingNumericEntry([first], first.anchor.key, true)).toBeUndefined();
  });

  it('cannot confirm an unproven alternative or incomplete correction', () => {
    const a = makeEntry('a');
    const entries: NumericQueueEntry[] = [{ ...a, review: { tesseract: '0.7m', outcome: 'unresolved' } }];
    expect(recordNumericQueueDecision(entries, a.anchor.key, 'second-opinion')).toEqual(entries);
    expect(recordNumericQueueDecision(entries, a.anchor.key, 'manual', '−0.7')).toEqual(entries);
    expect(recordNumericQueueDecision(entries, a.anchor.key, 'manual', ' −0.7 m ')).toEqual([
      { ...entries[0], decision: { value: '−0.7 m', source: 'manual' } },
    ]);
  });

  it('caps stored crops', () => {
    let entries: readonly NumericQueueEntry[] = [];
    for (let index = 0; index < 40; index++) entries = addNumericQueueEntry(entries, makeEntry(String(index)));
    expect(entries).toHaveLength(32);
    const a = makeEntry('large');
    const bytes = new Uint8Array(16_000_001);
    expect(addNumericQueueEntry([], { ...a, bytes })).toHaveLength(0);
  });
});
