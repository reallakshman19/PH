import type { Font, Glyph } from '@pdf-lib/fontkit';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { getExistingTextPageProgram } from '@/core/existing-text/existingTextPageProgram';
import type { ExistingTextNativeFitDiagnostic } from '@/core/existing-text/fitTypes';
import { decodeExistingTextString, type ExistingTextFontDecoder } from '@/core/existing-text/fontDecoding';
import { resolveIndependentTextShow, type IndependentTextShow } from '@/core/existing-text/independentTextShow';
import type { FontBox, PageRect } from '@/core/existing-text/nativeTextClearance';
import type { ExistingTextContentStreamReadResult, ExistingTextSimpleTextOperator } from '@/core/existing-text/provenanceTypes';
import type { PdfContentOperation, PdfContentTransform } from '@/core/pdf-content-stream';
import type { ExistingTextShowPlacement } from '@/core/existing-text/pageSpaceTextWalker';
import type { ExistingTextSpan } from '@/core/existing-text/types';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { loadArchivalFontkit } from '@/core/pdfa/lazyFontkit';
import { extractPdfFontFromPage } from './PdfLibFontExtractor';
import { proveEmbeddedFontExpansion } from './PdfLibExistingTextTrueType';

type PDFDict = import('pdf-lib').PDFDict;
type PDFDocument = import('pdf-lib').PDFDocument;
type PDFPage = import('pdf-lib').PDFPage;
type PDFRef = import('pdf-lib').PDFRef;
type Lib = Awaited<ReturnType<typeof pdfLib>>;
type MissingFit = Extract<ExistingTextNativeFitDiagnostic, { status: 'unmeasurable' }>;
type ReadyFit = Extract<ExistingTextNativeFitDiagnostic, { status: 'fits' }>;
const FONT_STREAM_LIMIT = 1_048_576;
const MAX_CANDIDATE_FONTS = 48;
const MAX_SCAN_PAGES = 512;

function fontName(name: string | null): string | undefined {
  return name?.replace(/^[A-Z]{6}\+/, '');
}

function boundedFont(dict: PDFDict, lib: Lib) {
  const key = lib.PDFName.of;
  if (dict.lookup(key('Subtype')) !== key('TrueType')
      || dict.lookup(key('Encoding')) !== key('WinAnsiEncoding')) return;
  const descriptor = dict.lookup(key('FontDescriptor'));
  if (!(descriptor instanceof lib.PDFDict) || descriptor.has(key('FontFile')) || descriptor.has(key('FontFile3'))) return;
  const flags = descriptor.lookup(key('Flags'));
  if (!(flags instanceof lib.PDFNumber) || !Number.isSafeInteger(flags.asNumber()) || (flags.asNumber() & 36) !== 32) return;
  const stream = descriptor.lookup(key('FontFile2'));
  if (!(stream instanceof lib.PDFRawStream) || stream.getContentsSize() > FONT_STREAM_LIMIT) return;
  const length = stream.dict.lookup(key('Length1'));
  if (!(length instanceof lib.PDFNumber) || !Number.isSafeInteger(length.asNumber()) || length.asNumber() <= 0 || length.asNumber() > FONT_STREAM_LIMIT) return;
  const bytes = lib.decodePDFRawStream(stream).getBytes(length.asNumber() + 1);
  return bytes.length === length.asNumber() ? Uint8Array.from(bytes) : undefined;
}

function glyph(font: Font, code: number): Glyph | undefined {
  const result = font.glyphForCodePoint(code);
  return result.id > 0 && font.hasGlyphForCodePoint(code) && result.advanceWidth > 0 ? result : undefined;
}

type DigitFont =
  | { kind: 'existing'; ref: PDFRef }
  | { kind: 'bundled'; dataUrl: string; fontSizePt: number; horizontalScale: number };
interface DigitPlan {
  show: IndependentTextShow;
  font: DigitFont;
  fit: ReadyFit;
  prefix: Uint8Array;
  code: number;
}

let bundledFontPromise: Promise<{ dataUrl: string; font: Font }> | undefined;
function loadBundledDigitFont(lib: Lib) {
  return bundledFontPromise ??= Promise.all([
    import('@/core/ocr/assets/drawing-ocr-sans.ttf?inline'), loadArchivalFontkit(),
  ]).then(([{ default: dataUrl }, fontkit]) => ({ dataUrl, font: fontkit.create(lib.decodeFromBase64DataUri(dataUrl)) }));
}

/** A missing final digit can use a verified document subset or the bundled
 * substitute. No overlays, font downloads, name-only matches or reflow. */
export async function planExistingTextDigitFallback(
  document: PDFDocument, page: PDFPage, lib: Lib, content: ExistingTextContentStreamReadResult,
  span: ExistingTextSpan, provenance: ExistingTextSimpleTextOperator, fit: MissingFit, signal?: AbortSignal,
): Promise<DigitPlan | undefined> {
  if (fit.reason !== 'MISSING_SUBSET_GLYPHS' || fit.missingCharacters?.length !== 1
    || !/^\d$/.test(fit.missingCharacters[0]) || !/^\d{2,}$/.test(span.text)
    || fit.replacementText.length !== span.text.length
    || fit.replacementText.slice(0, -1) !== span.text.slice(0, -1)
    || fit.replacementText.at(-1) !== fit.missingCharacters[0]
    || span.direction !== 'ltr' || span.rotationDegrees !== 0) return;
  const resolved = resolveIndependentTextShow(content, span);
  if ('reason' in resolved) return;
  const { show } = resolved;
  const { placement, operation } = show;
  const program = getExistingTextPageProgram(content);
  if (!program || provenance.operator !== 'Tj' || show.provenance.operator !== 'Tj'
    || show.provenance.streamRef !== provenance.streamRef || show.provenance.streamIndex !== provenance.streamIndex
    || show.provenance.operatorRange.start !== provenance.operatorRange.start
    || show.provenance.fontResourceName !== provenance.fontResourceName
    || program.operations[placement.operationIndex + 1]?.operator !== 'ET' || placement.renderingMode !== 0
    || placement.advancePt === null || placement.advancePt <= 0 || Math.abs(span.advanceWidthPt - placement.advancePt) > 0.05
    || placement.horizontalFontSize !== provenance.fontSizePt || placement.wordSpacing !== 0) return;
  const marked: boolean[] = [];
  for (const op of program.operations.slice(0, placement.operationIndex)) {
    if (op.operator === 'BDC' || op.operator === 'BMC') {
      const [tag, props] = op.operands;
      // A running header can be an Artifact. Do not admit tagged content,
      // property-list references, or anything carrying alternate text.
      marked.push(tag?.kind === 'name' && tag.name === 'Artifact' &&
        (op.operator === 'BMC' ? op.operands.length === 1 :
          op.operands.length === 2 && props?.kind === 'dict' &&
          Object.keys(props.entries).every(k => ['Attached', 'Subtype', 'Type'].includes(k))));
    } else if (op.operator === 'EMC' && marked.pop() === undefined) return;
  }
  if (marked.some(allowed => !allowed)) return;
  const operand = operation.operands[0];
  if (operand.kind !== 'hex-string' && operand.kind !== 'literal-string') return;
  const decoder = content.fontDecoders?.[provenance.fontResourceName];
  if (!decoder || decoder.codeBytes !== 1) return;
  const decoded = decodeExistingTextString(operand.bytes, decoder);
  if (!decoded || decoded.text !== span.text || operand.bytes.length !== span.text.length
    || operand.bytes.some((byte, i) => byte !== span.text.charCodeAt(i))) return;

  const code = fit.missingCharacters[0].charCodeAt(0);
  const oldCode = operand.bytes[operand.bytes.length - 1];
  const key = lib.PDFName.of;
  const srcFontDict = page.node.Resources()?.lookupMaybe(key('Font'), lib.PDFDict);
  const source = srcFontDict?.lookup(key(provenance.fontResourceName));
  if (!(source instanceof lib.PDFDict)) return;
  const originalWidth = decoder.widths.get(oldCode);
  const origin = placement.glyphOriginsPt?.[1];
  const advance = placement.advancePt;
  const prefix = operand.bytes.slice(0, -1);
  if (!originalWidth || origin === undefined || origin <= 0 || origin >= advance) return;
  const fontkit = await loadArchivalFontkit();
  throwIfAborted(signal, 'check existing PDF digit font');
  let original: Font;
  try {
    const raw = boundedFont(source, lib);
    if (!raw) return;
    original = fontkit.create(raw);
  } catch { return; }
  const originalName = fontName(original.postscriptName);
  if (!originalName || original.unitsPerEm <= 0) return;
  const anchors = [...new Set(operand.bytes)];
  if (anchors.length < 2 || anchors.some((code) => !glyph(original, code))) return;
  const metrics = (g: Glyph, f: Font): FontBox => {
    const { minX, minY, maxX, maxY } = g.cbox;
    const scale = 1000 / f.unitsPerEm;
    return [minX * scale, minY * scale, maxX * scale, maxY * scale];
  };
  const originalBoxes = anchors.map((digit) => metrics(glyph(original, digit)!, original));
  const bandMin = Math.min(...originalBoxes.map(b => b[1]));
  const bandMax = Math.max(...originalBoxes.map(b => b[3]));

  // Coarse whole-font bounding boxes can extend a full em beyond a short
  // hyphen. Tighten only the verified ASCII runs of this same embedded font;
  // all other text and paint retains the normal conservative bounds.
  const exactTextInk = new Map<number, PageRect | null>();
  for (const nearby of program.shows) {
    if (nearby.provenance.fontResourceName !== provenance.fontResourceName || !nearby.placement) continue;
    const position = nearby.placement;
    const bounds = asciiTextInk(program.operations[position.operationIndex], nearby.renderMatrix, position, decoder, original);
    if (bounds !== undefined) exactTextInk.set(position.operationIndex, bounds);
  }

  const prefixBounds = asciiTextInk({ ...operation, operands: [{ ...operand, bytes: prefix }] },
    show.renderMatrix, placement, decoder, original);
  if (!prefixBounds) return;

  const staysInSlot = (box: FontBox) => box.every(Number.isFinite)
    && box[0] >= 0 && box[2] <= originalWidth * 1000 && box[1] >= bandMin && box[3] <= bandMax
    && prefixBounds.right <= show.renderMatrix[4] + origin + box[0] * show.renderMatrix[0] / 1000 - 0.1
    && proveEmbeddedFontExpansion(page, lib, content, show, [origin, origin], 0, box, exactTextInk).status === 'clear';
  const result = (font: DigitFont): DigitPlan => ({
    show, font, prefix, code,
    fit: {
      schemaVersion: 1, status: 'fits', baseFont: fit.baseFont, sourceText: fit.sourceText,
      replacementText: fit.replacementText, observedAdvancePt: fit.observedAdvancePt,
      fontSizePt: fit.fontSizePt, tolerancePt: fit.tolerancePt,
      measuredSourceWidthPt: advance, measuredReplacementWidthPt: advance,
      observedToMetricScale: fit.observedAdvancePt / advance, projectedReplacementAdvancePt: advance,
      overflowPt: 0, ...(font.kind === 'bundled' ? { bundledDigitFallback: true } : { matchingEmbeddedDigit: true }),
    },
  });

  let examined = 0;
  const seen = new Set<PDFRef>();
  for (const donorPage of document.getPages().slice(0, MAX_SCAN_PAGES)) {
    throwIfAborted(signal, 'search for a matching embedded digit');
    const fonts = donorPage.node.Resources()?.lookupMaybe(key('Font'), lib.PDFDict);
    if (!fonts) continue;
    for (const [name, ref] of fonts.entries()) {
      if (!(ref instanceof lib.PDFRef) || seen.has(ref)) continue;
      seen.add(ref);
      try {
        const dict = fonts.lookup(name);
        if (!(dict instanceof lib.PDFDict) || dict === source
          || dict.lookup(key('Subtype')) !== key('TrueType') || dict.lookup(key('Encoding')) !== key('WinAnsiEncoding')) continue;
        const family = dict.lookup(key('BaseFont'));
        if (!(family instanceof lib.PDFName) || fontName(family.decodeText()) !== originalName) continue;
        if (++examined > MAX_CANDIDATE_FONTS) return;
        const donorMeta = extractPdfFontFromPage(donorPage, name.decodeText(), lib);
        if (!donorMeta || donorMeta.metrics.widths.get(code) !== originalWidth
          || (donorMeta.cMap && (donorMeta.cMap.codeSpaceBytes !== 1 || donorMeta.cMap.cidToUnicode.get(code) !== String.fromCharCode(code)))) continue;
        const raw = boundedFont(dict, lib);
        if (!raw) continue;
        const donor = fontkit.create(raw);
        if (fontName(donor.postscriptName) !== originalName || donor.unitsPerEm !== original.unitsPerEm
          || donor.italicAngle !== original.italicAngle || donor.subfamilyName !== original.subfamilyName) continue;
        if (!anchors.every(c => {
          const a = glyph(original, c)!;
          const b = glyph(donor, c);
          return b && a.advanceWidth === b.advanceWidth && a.path.toSVG() === b.path.toSVG();
        })) continue;
        const added = glyph(donor, code);
        if (!added || added.advanceWidth !== glyph(original, oldCode)!.advanceWidth) continue;
        const box = metrics(added, donor);
        if (staysInSlot(box)) return result({ kind: 'existing', ref });
      } catch { /* Invalid donor resource is not eligible. */ }
    }
  }

  // The app already ships this open font for OCR. Only the changed digit is
  // embedded, and it is measured against the source slot, not the whole row.
  if (original.italicAngle !== 0 || !/^(regular|book|normal|roman)$/i.test(original.subfamilyName ?? '')
    || /bold|black|italic|oblique|condensed/i.test(originalName)) return;
  throwIfAborted(signal, 'check bundled replacement digit');
  const { dataUrl, font } = await loadBundledDigitFont(lib);
  throwIfAborted(signal, 'check bundled replacement digit');
  const substitute = glyph(font, code);
  if (!substitute || font.unitsPerEm <= 0) return;
  const box = metrics(substitute, font);
  // Preserve the baseline. Fit the substitute within the height actually
  // used by the source digits; avoid visibly distorted or tiny characters.
  const sizeRatio = Math.min(1, box[3] > 0 ? bandMax / box[3] : 1, box[1] < 0 ? bandMin / box[1] : 1);
  const fontSizePt = fit.fontSizePt * sizeRatio;
  const advanceAtSize = substitute.advanceWidth / font.unitsPerEm * fontSizePt;
  const sourceCell = originalWidth * fit.fontSizePt + placement.charSpacing;
  const horizontalScale = sourceCell / (advanceAtSize + placement.charSpacing);
  if (!(sizeRatio >= 0.8 && horizontalScale >= 0.8 && horizontalScale <= 1.2
    && [fontSizePt, horizontalScale].every(Number.isFinite))) return;
  const scaled: FontBox = [box[0] * sizeRatio * horizontalScale, box[1] * sizeRatio,
    box[2] * sizeRatio * horizontalScale, box[3] * sizeRatio];
  return staysInSlot(scaled) ? result({ kind: 'bundled', dataUrl, fontSizePt, horizontalScale }) : undefined;

}

function asciiTextInk(
  op: PdfContentOperation,
  transform: PdfContentTransform,
  placement: ExistingTextShowPlacement,
  decoder: ExistingTextFontDecoder,
  font: Font,
): PageRect | null | undefined {
  const [sx, b, c, sy, x, y] = transform;
  if (sx <= 0 || sy <= 0 || b || c || placement.renderingMode !== 0
    || op.operands.length !== 1 || (op.operator !== 'Tj' && op.operator !== 'TJ')) return;
  const operand = op.operands[0];
  const pieces = operand.kind === 'array' ? operand.items : [operand];
  let cursor = 0;
  let started = false;
  let bounds: PageRect | undefined;
  for (const piece of pieces) {
    if (piece.kind === 'number') {
      // PDF.js/page-space reader already applies the leading TJ adjustment
      // to the rendering origin. Internal spacing must still be honored.
      if (started) cursor -= piece.value * sx / 1000;
      continue;
    }
    if (piece.kind !== 'hex-string' && piece.kind !== 'literal-string') return;
    for (const code of piece.bytes) {
      if (code < 32 || code > 126 || decoder.toUnicode.get(code) !== String.fromCharCode(code)) return;
      const width = decoder.widths.get(code);
      const g = glyph(font, code);
      if (width === undefined || !g || !Number.isFinite(cursor)) return;
      started = true;
      if (g.path.toSVG().length) {
        const { minX, minY, maxX, maxY } = g.cbox;
        if (![minX, minY, maxX, maxY].every(Number.isFinite)) return;
        const rect = {
          left: x + cursor + minX * sx / font.unitsPerEm, bottom: y + minY * sy / font.unitsPerEm,
          right: x + cursor + maxX * sx / font.unitsPerEm, top: y + maxY * sy / font.unitsPerEm,
        };
        bounds = bounds ? { left: Math.min(bounds.left, rect.left), bottom: Math.min(bounds.bottom, rect.bottom),
          right: Math.max(bounds.right, rect.right), top: Math.max(bounds.top, rect.top) } : rect;
      }
      cursor += width * sx + (placement.charSpacing + (code === 32 ? placement.wordSpacing : 0)) * placement.advanceScale;
    }
  }
  return bounds ?? (started ? null : undefined);
}
