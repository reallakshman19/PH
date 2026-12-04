import { decodeExistingTextString, existingTextCodeWidth, type ExistingTextFontDecoder } from './fontDecoding';

export interface EditableGlyphRun {
  sourceFont: boolean;
  hex: string;
  advanceEm: number;
}

interface GlyphCode {
  hex: string;
  width: number;
}

/** Only reuse source codes actually observed in a rendered show, never
 * assume that a subset's Unicode map implies a usable embedded outline. */
export function observedGlyphCodes(
  decoder: ExistingTextFontDecoder | undefined, operands: readonly Uint8Array[],
): ReadonlyMap<string, GlyphCode> {
  const result = new Map<string, GlyphCode>();
  if (!decoder) return result;
  for (const bytes of operands) {
    const decoded = decodeExistingTextString(bytes, decoder);
    if (!decoded) continue;
    for (const code of decoded.codes) {
      const text = decoder.toUnicode.get(code);
      const width = existingTextCodeWidth(decoder, code);
      if (!text || width === null || !Number.isFinite(width) || width < 0) continue;
      if (!result.has(text)) result.set(text, { hex: code.toString(16).padStart(decoder.codeBytes * 2, '0'), width });
    }
  }
  return result;
}

/** Resolve the original glyph first, including multi-codepoint ligatures.
 * A substitute run is used only for characters absent from the source map. */
export function composeEditableGlyphRuns(
  text: string, original: ReadonlyMap<string, GlyphCode>,
  substitute: (character: string) => GlyphCode,
): EditableGlyphRun[] {
  const runs: EditableGlyphRun[] = [];
  const keys = [...original.keys()].sort((a,b) => b.length-a.length);
  for (let offset = 0; offset < text.length;) {
    const source = keys.find(key => text.startsWith(key, offset));
    const token = source ?? String.fromCodePoint(text.codePointAt(offset)!);
    const glyph = source ? original.get(source)! : substitute(token);
    if (!Number.isFinite(glyph.width) || glyph.width < 0) throw new Error('Invalid replacement glyph metric');
    const previous = runs.at(-1);
    if (previous && previous.sourceFont === Boolean(source)) {
      previous.hex += glyph.hex;
      previous.advanceEm += glyph.width;
    } else {
      runs.push({ sourceFont: Boolean(source), hex: glyph.hex, advanceEm: glyph.width });
    }
    offset += token.length;
  }
  return runs;
}
