import { NATIVE_REPLACEMENT_FONTS, freeTextFace } from '@/core/annotations/freeTextTypography';
import { decodeExistingTextString, existingTextCodeWidth } from '@/core/existing-text/fontDecoding';
import { EXISTING_TEXT_NATIVE_FIT_TOLERANCE_PT, type ExistingTextNativeFitDiagnostic } from '@/core/existing-text/fitTypes';
import { resolveIndependentTextShow } from '@/core/existing-text/independentTextShow';
import type { FontBox } from '@/core/existing-text/nativeTextClearance';
import type { ExistingTextContentStreamReadResult, ExistingTextSimpleTextOperator } from '@/core/existing-text/provenanceTypes';
import type { ExistingTextEditIntent, ExistingTextSpan, ExistingTextSpanStyleOverride } from '@/core/existing-text/types';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import type { PdfFontMetadata } from '@/core/pdf-fonts';
import { editorPdfFontName } from '@/core/pdf-fonts/editorPdfFont';
import { existingTextFontBox, resolveBestMatchingStandard14Font, standardFontEmbedderForBaseFont } from './PdfLibExistingTextFont';
import { MAX_TRACKING_REDUCTION_EM, MINIMUM_ADVANCE_RATIO, isOutsideMarkedContent,
  proveEmbeddedFontExpansion } from './PdfLibExistingTextTrueType';

type Lib = Awaited<ReturnType<typeof pdfLib>>;

type NativeReplacementFont = (typeof NATIVE_REPLACEMENT_FONTS)[number];

export function nativeReplacementFont(style?: ExistingTextSpanStyleOverride): NativeReplacementFont | undefined {
  if (!style || Object.entries(style).some(([key, value]) => key !== 'fontFamily' && value !== undefined)) return;
  return NATIVE_REPLACEMENT_FONTS.find((family) => family === style.fontFamily);
}

/** Prove the new ink in page space while keeping the original text show and graphics context. */
export function planExistingTextNativeFontEdit(
  content: ExistingTextContentStreamReadResult,
  span: ExistingTextSpan,
  provenance: ExistingTextSimpleTextOperator,
  intent: ExistingTextEditIntent,
  metadata: PdfFontMetadata,
  page: import('pdf-lib').PDFPage,
  lib: Lib,
) {
  const chosenFont = nativeReplacementFont(intent.styleOverride);
  if ((intent.styleOverride && !chosenFont) || span.rotationDegrees !== 0
    || !/^[\x20-\x7e]+$/.test(intent.replacementText)
    || (!chosenFont && metadata.subtype !== 'Type1' && metadata.subtype !== 'Type0')) return;

  const source = resolveIndependentTextShow(content, span);
  if ('reason' in source) return;
  const { show } = source;
  const { placement, operation } = show;
  const operand = operation.operands[0];
  const advance = placement.advancePt;
  if (show.provenance.operator !== 'Tj' || show.provenance.streamRef !== provenance.streamRef
    || show.provenance.streamIndex !== provenance.streamIndex || show.provenance.operatorRange.start !== provenance.operatorRange.start
    || show.provenance.operatorRange.end !== provenance.operatorRange.end || show.provenance.fontResourceName !== provenance.fontResourceName
    || show.provenance.decodedText !== span.text || placement.renderingMode !== 0
    || !isOutsideMarkedContent(content, placement.operationIndex)
    || placement.charSpacing !== 0 || placement.wordSpacing !== 0 || advance === null || advance <= 0
    || !Number.isFinite(advance) || (operand.kind !== 'literal-string' && operand.kind !== 'hex-string')) return;

  // With the source font, keep the original glyph codes when only appending.
  const appending = !chosenFont && intent.replacementText.startsWith(span.text);
  const text = appending ? intent.replacementText.slice(span.text.length) : intent.replacementText;
  if (!text) return;
  const decoder = content.fontDecoders?.[provenance.fontResourceName];
  let baseFont = metadata.baseFont;
  let font: ReturnType<typeof standardFontEmbedderForBaseFont> | undefined;
  let fontBox: FontBox | undefined;
  let codes: number[];
  let widths: number[];
  if (chosenFont) {
    const sourceFace = resolveBestMatchingStandard14Font(metadata);
    baseFont = editorPdfFontName(freeTextFace(chosenFont), sourceFace.includes('Bold'), /Italic|Oblique/.test(sourceFace));
    const embedder = standardFontEmbedderForBaseFont(baseFont, lib);
    font = embedder;
    const [left, bottom, right, top] = embedder.font.FontBBox;
    fontBox = [left, bottom, right, top];
    codes = [...embedder.encodeText(text).asBytes()];
    widths = Array.from(text, (character) => embedder.widthOfTextAtSize(character, 1));
  } else {
    if (!decoder || (metadata.subtype === 'Type0' && decoder.codeBytes !== 2)) return;
    fontBox = existingTextFontBox(metadata, lib);
    // A subset's Unicode table can describe codes beyond the embedded glyphs.
    // Reuse only the CID codes this text show already proved it can display.
    const sourceCodes = metadata.subtype === 'Type0' ? decodeExistingTextString(operand.bytes, decoder) : undefined;
    if (metadata.subtype === 'Type0' && !sourceCodes) return;
    const observedCodes = sourceCodes && new Set(sourceCodes.codes);
    const byCharacter = new Map<string, { code: number; width: number }>();
    for (const [code, character] of decoder.toUnicode) {
      if (observedCodes && !observedCodes.has(code)) continue;
      const width = existingTextCodeWidth(decoder, code);
      if (width !== null && Number.isFinite(width) && width > 0 && !byCharacter.has(character)) {
        byCharacter.set(character, { code, width });
      }
    }
    const glyphs = Array.from(text, (character) => byCharacter.get(character));
    if (!glyphs.every((glyph) => glyph !== undefined)) return;
    codes = glyphs.map((glyph) => glyph.code);
    widths = glyphs.map((glyph) => glyph.width);
  }
  if (!fontBox || codes.length !== widths.length || widths.some((width) => !Number.isFinite(width) || width <= 0)) return;

  const start = appending ? advance : 0;
  let end = start;
  let last = start;
  for (const width of widths) {
    last = end;
    end += width * show.renderMatrix[0];
  }
  if (!Number.isFinite(end) || end <= start) return;
  const naturalAdvance = end;
  const clearance = proveEmbeddedFontExpansion(page, lib, content, show, [start, last], end, fontBox);
  let trackingReduction: number | undefined;
  if (clearance.status !== 'clear') {
    if (clearance.status !== 'blocked' || chosenFont || !decoder || placement.advanceScale <= 0 ||
      !Number.isFinite(placement.advanceScale) ||
      clearance.availablePt / naturalAdvance < MINIMUM_ADVANCE_RATIO) return;
    const sourceGlyphs = appending ? decodeExistingTextString(operand.bytes, decoder) : undefined;
    if (appending && !sourceGlyphs) return;
    const allCodes = [...(sourceGlyphs?.codes ?? []), ...codes];
    if (allCodes.length < 2) return;
    const reduction = (clearance.requiredPt - clearance.availablePt + EXISTING_TEXT_NATIVE_FIT_TOLERANCE_PT) /
      (allCodes.length - 1);
    if (reduction > show.renderMatrix[0] * MAX_TRACKING_REDUCTION_EM || allCodes.some((code) =>
      (existingTextCodeWidth(decoder, code) ?? 0) * show.renderMatrix[0] <= reduction)) return;
    end -= reduction * allCodes.length;
    last -= reduction * (allCodes.length - 1);
    if (proveEmbeddedFontExpansion(page, lib, content, show, [0, last], end, fontBox).status !== 'clear') return;
    trackingReduction = reduction;
  }

  const hexWidth = font ? 2 : (decoder?.codeBytes ?? 1) * 2;
  const prefix = appending ? Array.from(operand.bytes, (code) => code.toString(16).padStart(2, '0')).join('') : '';
  const hex = codes.map((code) => code.toString(16).padStart(hexWidth, '0')).join('');
  const fit: Extract<ExistingTextNativeFitDiagnostic, { status: 'fits' }> = {
    schemaVersion: 1, status: 'fits', baseFont, sourceText: span.text, replacementText: intent.replacementText,
    observedAdvancePt: span.advanceWidthPt, fontSizePt: provenance.fontSizePt, tolerancePt: EXISTING_TEXT_NATIVE_FIT_TOLERANCE_PT,
    measuredSourceWidthPt: advance, measuredReplacementWidthPt: naturalAdvance, observedToMetricScale: span.advanceWidthPt / advance,
    projectedReplacementAdvancePt: end, overflowPt: 0, expansionClearance: 'proved',
    ...(trackingReduction !== undefined && { letterSpacingReductionPt: trackingReduction }),
  };
  return {
    show, font, operand: '<' + prefix + hex + '>', fit,
    charSpacing: trackingReduction === undefined ? undefined : -trackingReduction / placement.advanceScale,
  };
}
