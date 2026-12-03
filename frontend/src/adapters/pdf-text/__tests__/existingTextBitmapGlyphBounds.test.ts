import { describe, expect, it } from 'vitest';
import { staticTrueTypeBitmapBounds } from '../existingTextBitmapGlyphBounds';

function strike() {
  const bytes = new Uint8Array(256);
  const v = new DataView(bytes.buffer);
  const u16 = (at: number, n: number) => v.setUint16(at, n);
  const u32 = (at: number, n: number) => v.setUint32(at, n);
  u32(0, 0x10000); u16(4, 5);
  for (const [i, [name, start, length]] of [
    ['head', 100, 4], ['loca', 104, 4], ['glyf', 108, 4], ['EBLC', 112, 84], ['EBDT', 200, 11],
  ].entries()) {
    bytes.set(new TextEncoder().encode(String(name)), 12 + i * 16);
    u32(20 + i * 16, Number(start)); u32(24 + i * 16, Number(length));
  }
  u32(112, 0x20000); u32(116, 1);
  u32(120, 56); u32(124, 28); u32(128, 1); bytes.set([12, 16, 1], 164);
  // One sparse glyph, index format 4, small-metrics image format 1.
  u16(168, 7); u16(170, 7); u32(172, 8);
  u16(176, 4); u16(178, 1); u32(180, 4); u32(184, 1);
  u16(188, 7); u16(190, 0); u16(192, 0xffff); u16(194, 7);
  u32(200, 0x20000); bytes.set([2, 6, 255, 4, 6, 255, 255], 204);
  return bytes;
}

describe('bounded glyph bitmap proof', () => {
  it('accounts for the embedded bitmap footprint rather than treating the outline as the whole glyph', () => {
    expect(staticTrueTypeBitmapBounds(strike())?.get(7)).toEqual({
      left: -1 / 12, right: 5 / 12, bottom: 2 / 16, top: 4 / 16,
    });
  });
  it('returns unknown instead of no ink for unsupported or truncated bitmap tables', () => {
    const unknown = strike();
    new DataView(unknown.buffer).setUint16(178, 99);
    expect(staticTrueTypeBitmapBounds(unknown)).toBeUndefined();
    expect(staticTrueTypeBitmapBounds(strike().subarray(0, 207))).toBeUndefined();
  });
});
