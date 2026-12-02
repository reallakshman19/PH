import { describe, expect, it } from 'vitest';
import { readWriterParagraphTypography, readWriterTabStopDeclaration } from './writerParagraphTypography';
import { resolveWriterTab, serializeWriterTabStops, writerDecimalAnchor } from './writerTabStops';

describe('Word paragraph tab stops', () => {
  it('round-trips explicit stops, clear/bar, numbering and leaders without converting to a repeating interval', () => {
    const stops = readWriterTabStopDeclaration('clear 36pt list 24pt left 40pt right dotted 318pt bar 3in center 125pt decimal middleDot 200pt')!;
    expect(stops.map(stop => [stop.alignment, stop.position, stop.leader])).toEqual([
      ['num', 24, 'none'], ['clear', 36, 'none'], ['left', 40, 'none'], ['center', 125, 'none'],
      ['decimal', 200, 'middleDot'], ['bar', 216, 'none'], ['right', 318, 'dot'],
    ]);
    expect(readWriterParagraphTypography(`--writer-tab-stops:${serializeWriterTabStops(stops)}`).tabStops).toEqual(stops);
    expect(readWriterTabStopDeclaration('left 40pt right url(https://example.com)')).toBeUndefined();
    expect(readWriterTabStopDeclaration('right 999999px')).toBeUndefined();
  });

  it('uses the next explicit stop, aligns its field without overlap, and uses default stops afterwards', () => {
    const stops = readWriterTabStopDeclaration('left 40pt left 98pt center 150pt decimal 200pt right dotted 318pt bar 334pt clear 360pt')!;
    const field = { width: 48, decimal: 17 };
    expect(resolveWriterTab(stops, 17, 420, field).advance).toBe(23);
    expect(resolveWriterTab(stops, 60, 420, field).advance).toBe(38);
    expect(resolveWriterTab(stops, 100, 420, field).advance).toBe(26);
    expect(resolveWriterTab(stops, 160, 420, field).advance).toBe(23);
    expect(resolveWriterTab(stops, 220, 420, field)).toEqual({ advance: 50, leader: 'dot' });
    expect(resolveWriterTab(stops, 310, 420, field).advance).toBe(0);
    expect(resolveWriterTab(stops, 335, 420, field).advance).toBe(61);
    expect(writerDecimalAnchor('USD 124.56')).toBe(7);
    expect(writerDecimalAnchor('USD 124 tax')).toBe(7);
  });
});
