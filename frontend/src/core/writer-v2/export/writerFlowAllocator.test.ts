import { describe, expect, it } from 'vitest';
import { allocateWriterFlowFrames, type FlowMeasuredBlock } from './writerFlowAllocator';

const measure = (kind: FlowMeasuredBlock['kind'], count: number, advance = 10, before = 0, after = 0): FlowMeasuredBlock => ({
  kind, before, after, lines: Array.from({ length: count }, () => ({ advance, extent: advance })),
});

describe('Writer Auto-flow page allocation', () => {
  it('covers every line exactly once over different first and continuation heights', () => {
    const frames = allocateWriterFlowFrames([measure('paragraph', 10)], 25, 36);
    expect(frames.map(frame => frame.ranges)).toEqual([
      [{ blockIndex: 0, startLine: 0, endLine: 2 }],
      [{ blockIndex: 0, startLine: 2, endLine: 5 }],
      [{ blockIndex: 0, startLine: 5, endLine: 8 }],
      [{ blockIndex: 0, startLine: 8, endLine: 10 }],
    ]);
  });

  it('moves a heading with at least two following lines, then continues the same paragraph', () => {
    const frames = allocateWriterFlowFrames([
      measure('paragraph', 2), measure('heading', 1, 10, 0, 5), measure('paragraph', 7),
    ], 40, 40);
    expect(frames[0].ranges.map(x => x.blockIndex)).toEqual([0]);
    expect(frames[1].ranges).toEqual([
      { blockIndex: 1, startLine: 0, endLine: 1 },
      { blockIndex: 2, startLine: 0, endLine: 2 },
    ]);
    expect(frames[2].ranges[0].startLine).toBe(2);
  });

  it('uses rendered extent rather than a shorter explicit line advance', () => {
    const b = measure('paragraph', 1);
    const bigGlyph = { ...b, lines: [{ advance: 10, extent: 30 }] };
    expect(allocateWriterFlowFrames([bigGlyph], 18, 41)).toHaveLength(2);
    expect(() => allocateWriterFlowFrames([bigGlyph], 18, 21)).toThrow(/taller than/);
  });

  it('prefers a paragraph boundary when the full paragraph fits the next page', () => {
    const p = measure('paragraph', 3, 10, 0, 5);
    const frames = allocateWriterFlowFrames([p, p], 52, 40);
    expect(frames.map(frame => frame.ranges.map(r => r.blockIndex))).toEqual([[0], [1]]);
  });

  it('bounds page generation rather than looping on an impossible or pathological story', () => {
    expect(() => allocateWriterFlowFrames([measure('heading', 4)], 20, 30)).toThrow(/heading/);
    expect(() => allocateWriterFlowFrames([measure('paragraph', 20)], 20, 20, 3)).toThrow(/exceeds 3 pages/);
  });
});
