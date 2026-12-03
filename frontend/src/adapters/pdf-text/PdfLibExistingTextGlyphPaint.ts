import type { Font, Glyph } from '@pdf-lib/fontkit';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { getExistingTextPageProgram } from '@/core/existing-text/existingTextPageProgram';
import { decodeExistingTextString, existingTextCodeWidth, type ExistingTextFontDecoder } from '@/core/existing-text/fontDecoding';
import type { PageRect } from '@/core/existing-text/nativeTextClearance';
import type { ExistingTextContentStreamReadResult } from '@/core/existing-text/provenanceTypes';
import type { PdfContentOperation, PdfContentTransform } from '@/core/pdf-content-stream';
import type { ExistingTextShowPlacement } from '@/core/existing-text/pageSpaceTextWalker';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { staticTrueTypeBitmapBounds } from './existingTextBitmapGlyphBounds';
import { loadArchivalFontkit, type PdfLibFontkit } from '@/core/pdfa/lazyFontkit';

type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Dict = import('pdf-lib').PDFDict;
type RawStream = import('pdf-lib').PDFRawStream;
type Page = import('pdf-lib').PDFPage;
type Outline = (code: number) => Glyph | undefined;
interface StaticFont {
  font: Font;
  bitmap: ReadonlyMap<number, PageRect>;
}
interface FontBinding extends StaticFont { glyph: Outline; }
const MAX_FONT_BYTES = 1024 * 1024;
const MAX_FONT_RESOURCES = 32;
const MAX_PROVED_GLYPHS = 20_000;

/** Resolve only outline fonts whose PDF character-to-glyph binding is known.
 * Unresolved streams retain their conservative paint bounds in the caller. */
export async function readVerifiedGlyphPaint(
  page: Page, lib: Lib, content: ExistingTextContentStreamReadResult, signal?: AbortSignal,
): Promise<ReadonlyMap<number, readonly PageRect[]>> {
  const result = new Map<number, readonly PageRect[]>();
  const program = getExistingTextPageProgram(content);
  const key = lib.PDFName.of;
  const fonts = page.node.Resources()?.lookupMaybe(key('Font'), lib.PDFDict);
  if (!program || !fonts || !content.fontDecoders) return result;
  const fontkit = await loadArchivalFontkit();
  const streams = new Map<RawStream, StaticFont | null>();
  const resolved = new Map<string, FontBinding | undefined>();
  let uninspected = MAX_PROVED_GLYPHS;
  for (const show of program.shows) {
    throwIfAborted(signal, 'verify PDF glyph footprints');
    const { placement, provenance } = show;
    if (uninspected <= 0) break;
    if (!placement || placement.renderingMode !== 0) continue;
    const resource = provenance.fontResourceName;
    const decoder = content.fontDecoders[resource];
    if (!decoder) continue;
    if (!resolved.has(resource) && resolved.size < MAX_FONT_RESOURCES) {
      const source = fonts.lookup(key(resource));
      let font: FontBinding | undefined;
      try {
        if (source instanceof lib.PDFDict) font = readFont(source, lib, fontkit, streams, decoder);
      } catch { /* Unknown font: prefer broad bounds, never drop its paint. */ }
      resolved.set(resource, font);
    }
    const outline = resolved.get(resource);
    if (!outline) continue;
    const op = program.operations[placement.operationIndex];
    const first = op.operands[0];
    const parts = first?.kind === 'array' ? first.items : op.operands;
    const codeCount = parts.reduce((total, part) => total + (part.kind === 'literal-string' || part.kind === 'hex-string'
      ? Math.ceil(part.bytes.length / decoder.codeBytes) : 0), 0);
    uninspected -= codeCount;
    if (uninspected < 0) break;
    // Never substitute precise bounds for stroke, clipping or rotated paint.
    try {
      const paint = showGlyphPaint(op, show.renderMatrix, placement, decoder, outline, codeCount);
      if (paint) result.set(placement.operationIndex, paint.ink);
    } catch { /* Malformed outline: keep the conservative bound for this show. */ }
  }
  return result;
}

function readFont(
  root: Dict, lib: Lib, fontkit: PdfLibFontkit, streams: Map<RawStream, StaticFont | null>, decoder: ExistingTextFontDecoder,
) {
  const key = lib.PDFName.of;
  const subtype = root.lookup(key('Subtype'));
  let dict = root;
  let cid = false;
  if (subtype === key('Type0') && decoder.codeBytes === 2 && root.lookup(key('Encoding')) === key('Identity-H')) {
    const descendants = root.lookup(key('DescendantFonts'));
    if (!(descendants instanceof lib.PDFArray) || descendants.size() !== 1) return;
    const descendant = descendants.lookup(0);
    if (!(descendant instanceof lib.PDFDict) || descendant.lookup(key('Subtype')) !== key('CIDFontType2')
      || descendant.lookup(key('CIDToGIDMap')) !== key('Identity')) return;
    dict = descendant;
    cid = true;
  } else if (!(subtype === key('TrueType') && decoder.codeBytes === 1
    && root.lookup(key('Encoding')) === key('WinAnsiEncoding'))) return;
  const descriptor = dict.lookup(key('FontDescriptor'));
  if (!(descriptor instanceof lib.PDFDict) || descriptor.has(key('FontFile')) || descriptor.has(key('FontFile3'))) return;
  const flags = descriptor.lookup(key('Flags'));
  if (!cid && (!(flags instanceof lib.PDFNumber) || (flags.asNumber() & 36) !== 32)) return;
  const stream = descriptor.lookup(key('FontFile2'));
  if (!(stream instanceof lib.PDFRawStream) || stream.getContentsSize() > MAX_FONT_BYTES) return;
  if (!streams.has(stream)) {
    streams.set(stream, null);
    const length = stream.dict.lookup(key('Length1'));
    if (!(length instanceof lib.PDFNumber) || !Number.isSafeInteger(length.asNumber())
      || length.asNumber() <= 0 || length.asNumber() > MAX_FONT_BYTES) return;
    const raw = lib.decodePDFRawStream(stream).getBytes(length.asNumber() + 1);
    if (raw.length !== length.asNumber()) return;
    const bitmap = staticTrueTypeBitmapBounds(raw);
    if (bitmap === undefined) return;
    streams.set(stream, { font: fontkit.create(Uint8Array.from(raw)), bitmap });
  }
  const parsed = streams.get(stream);
  if (!parsed || !(parsed.font.unitsPerEm > 0)) return;
  const { font, bitmap } = parsed;
  const cache = new Map<number, Glyph | undefined>();
  const glyph: Outline = code => {
    if (cache.has(code)) return cache.get(code);
    let actual: Glyph | undefined;
    if (cid) {
      if (code > 0 && code < font.numGlyphs) actual = font.getGlyph(code);
    } else if (code >= 32 && code <= 126 && decoder.toUnicode.get(code) === String.fromCharCode(code)
      && font.hasGlyphForCodePoint(code)) {
      const candidate = font.glyphForCodePoint(code);
      if (candidate.id > 0) actual = candidate;
    }
    cache.set(code, actual);
    return actual;
  };
  return { font, glyph, bitmap };
}

function showGlyphPaint(
  op: PdfContentOperation, transform: PdfContentTransform, placement: ExistingTextShowPlacement,
  decoder: ExistingTextFontDecoder, outline: FontBinding, limit: number,
): { count: number; ink: PageRect[] } | undefined {
  const [sx, b, c, sy, x, y] = transform;
  if (!(sx > 0 && sy > 0) || b !== 0 || c !== 0 || (op.operator !== 'Tj' && op.operator !== 'TJ')
    || op.operands.length !== 1) return;
  const operand = op.operands[0];
  const pieces = operand.kind === 'array' ? operand.items : [operand];
  const ink: PageRect[] = [];
  let count = 0;
  let cursor = 0;
  let started = false;
  for (const piece of pieces) {
    if (piece.kind === 'number') {
      // The page-space rendering matrix already includes leading TJ adjustments.
      if (started) cursor -= piece.value * sx / 1000;
      continue;
    }
    if (piece.kind !== 'hex-string' && piece.kind !== 'literal-string') return;
    if (piece.bytes.length / decoder.codeBytes > limit - count) return;
    // Even an empty first string terminates the leading TJ displacement
    // represented by the walker's initial rendering matrix.
    started = true;
    const decoded = decodeExistingTextString(piece.bytes, decoder);
    if (!decoded) return;
    for (const code of decoded.codes) {
      const glyph = outline.glyph(code);
      const width = existingTextCodeWidth(decoder, code);
      if (!glyph || width === null || !Number.isFinite(width) || !Number.isFinite(cursor)) return;
      count++;
      if (glyph.path.toSVG().length) {
        const { minX, minY, maxX, maxY } = glyph.cbox;
        const p = outline.font.unitsPerEm;
        const box = {
          left: x + cursor + minX * sx / p, bottom: y + minY * sy / p,
          right: x + cursor + maxX * sx / p, top: y + maxY * sy / p,
        };
        if (!Object.values(box).every(Number.isFinite)) return;
        if (!(box.left < box.right && box.bottom < box.top)) return;
        ink.push(box);
      }
      const bitmap = outline.bitmap.get(glyph.id);
      if (bitmap) {
        ink.push({ left: x + cursor + bitmap.left * sx, bottom: y + bitmap.bottom * sy,
          right: x + cursor + bitmap.right * sx, top: y + bitmap.top * sy });
      }
      cursor += width * sx + (placement.charSpacing + (decoder.codeBytes === 1 && code === 32 ? placement.wordSpacing : 0)) * placement.advanceScale;
    }
  }
  return count ? { ink, count } : undefined;
}
