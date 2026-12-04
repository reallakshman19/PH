import { describe, expect, it } from 'vitest';
import { composeEditableGlyphRuns, missingEditableGlyphs, observedGlyphCodes } from './editableGlyphRuns';

describe('source-preserving glyph runs', () => {
  const decoder = { codeBytes: 2 as const, toUnicode: new Map([[3,'A'],[7,'B'],[9,'1'],[10,'fi']]),
    widths: new Map([[3,0.6],[7,0.5],[9,0.4],[10,0.8]]), defaultWidth: null };
  const original = observedGlyphCodes(decoder, [Uint8Array.from([0,3,0,7,0,10])]);
  const fallback = (s: string) => ({ hex: s.charCodeAt(0).toString(16).padStart(2,'0'), width: 0.5 });
  it('keeps observed original glyphs around an arbitrary missing digit', () => {
    expect(composeEditableGlyphRuns('A1B', original, fallback)).toEqual([
      { sourceFont: true, hex:'0003', advanceEm:0.6 },
      { sourceFont:false, hex:'31', advanceEm:0.5 },
      { sourceFont:true, hex:'0007', advanceEm:0.5 },
    ]);
  });
  it('collects only distinct codepoints that are missing from the drawn source', () => {
    expect(missingEditableGlyphs('AfiΔЖé±Δ🧪B', original)).toEqual(['Δ', 'Ж', 'é', '±', '🧪']);
  });
  it('retains multi-codepoint source glyphs and does not assume unused subset codes exist', () => {
    expect(composeEditableGlyphRuns('fi1', original, fallback)).toEqual([
      { sourceFont:true, hex:'000a', advanceEm:0.8 }, { sourceFont:false, hex:'31', advanceEm:0.5 },
    ]);
  });
});
