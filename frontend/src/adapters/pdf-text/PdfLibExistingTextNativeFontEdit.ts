import { findImportedNativeFont } from './nativeImportedFont';
import { findNativeFontDonor } from './nativeFontDonor';
import { augmentNativeSourceFont } from './nativeFontAugmentation';
import { inventoryNativeFont, mergeVerifiedSourceGlyphs } from './nativeFontInventory';
import { NATIVE_REPLACEMENT_FONTS, STANDARD_NATIVE_REPLACEMENT_FONTS, freeTextFace, isEmbeddedEditorFont } from '@/core/annotations/freeTextTypography';
import { decodeExistingTextString, existingTextCodeWidth } from '@/core/existing-text/fontDecoding';
import { EXISTING_TEXT_NATIVE_FIT_TOLERANCE_PT, type ExistingTextNativeFitDiagnostic } from '@/core/existing-text/fitTypes';
import { isNextLineTextShow } from '@/core/existing-text/provenanceTypes';
import { interpretEditableTextObject } from '@/core/existing-text/editableTextObject';
import { composeEditableGlyphRuns, missingEditableGlyphs, observedGlyphCodes, type EditableGlyphRun } from '@/core/existing-text/editableGlyphRuns';
import { describeFragment, resolveIndependentTextRow } from '@/core/existing-text/independentTextShow';
import { findBundledTextFont } from './PdfLibExistingTextLayoutFont';
import { extractPdfFontFromPage } from './PdfLibFontExtractor';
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
  // The synchronous legacy planner only writes Standard-14 fonts.
  if (chosenFont && !STANDARD_NATIVE_REPLACEMENT_FONTS.some(f => f === chosenFont)) return;
  if ((intent.styleOverride && !chosenFont) || span.rotationDegrees !== 0
    || !/^[\x20-\x7e]+$/.test(intent.replacementText)
    || (!chosenFont && metadata.subtype !== 'Type1' && metadata.subtype !== 'Type0')) return;

  const source = interpretEditableTextObject(content, span, provenance);
  if (!source) return;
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
    show, font, embeddedFontRef: undefined as import('pdf-lib').PDFRef | undefined, operand: '<' + prefix + hex + '>', fit,
    prefixOperand: undefined as string | undefined,
    runs: undefined as EditableGlyphRun[] | undefined,
    leadingAdjustment: undefined as number | undefined,
    resetWordSpacing: false,
    charSpacing: trackingReduction === undefined ? undefined : -trackingReduction / placement.advanceScale,
  };
}

/** Rebuild the selected show in its original graphics context. The common
 * writer restores the font, spacing and subsequent text cursor. No whiteout. */
export async function planExistingTextObjectRewrite(
  content: ExistingTextContentStreamReadResult,
  span: ExistingTextSpan,
  provenance: ExistingTextSimpleTextOperator,
  intent: ExistingTextEditIntent,
  metadata: PdfFontMetadata,
  page: import('pdf-lib').PDFPage,
  lib: Lib,
) {
  const object = interpretEditableTextObject(content, span, provenance);
  const chosenFont = nativeReplacementFont(intent.styleOverride);
  if (!object || (intent.styleOverride && !chosenFont) ||
      !intent.replacementText.trim() || /\p{Cc}/u.test(intent.replacementText)) return;
  const { show, advancePt, baseline } = object;
  const { placement, operation } = show;
  // ActualText and text clipping require a separate reconstruction strategy.
  if (placement.renderingMode !== 0 || !isOutsideMarkedContent(content, placement.operationIndex) ||
      placement.textSpaceFontSize <= 0 || span.direction === 'ttb') return;
  const decoder = content.fontDecoders?.[provenance.fontResourceName];
  const inventory = await inventoryNativeFont(page, provenance.fontResourceName, decoder, lib);
  const namedMetadata = inventory?.postscriptName ? {
    ...metadata, baseFont: inventory.postscriptName, cleanFontFamily: inventory.familyName,
  } : metadata;
  const sourceFace = resolveBestMatchingStandard14Font(namedMetadata);
  const baseFont = chosenFont
    ? editorPdfFontName(freeTextFace(chosenFont), sourceFace.includes('Bold'), /Italic|Oblique/.test(sourceFace))
    : sourceFace;
  const substitute = standardFontEmbedderForBaseFont(baseFont, lib);
  const sourceOperand = operation.operands[operation.operator === '"' ? 2 : 0];
  const array = sourceOperand?.kind === 'array' ? sourceOperand.items : [];
  const strings = sourceOperand?.kind === 'literal-string' || sourceOperand?.kind === 'hex-string'
    ? [sourceOperand.bytes]
    : array.flatMap(item => item.kind === 'literal-string' || item.kind === 'hex-string' ? [item.bytes] : []);
  const original = chosenFont ? new Map() : mergeVerifiedSourceGlyphs(observedGlyphCodes(decoder, strings), inventory);
  let leadingAdjustment = 0;
  for (const item of array) {
    if (item.kind !== 'number') break;
    leadingAdjustment += item.value;
  }
  const prefixOperand = !chosenFont && (show.provenance.operator === 'Tj' || isNextLineTextShow(show.provenance.operator)) &&
    intent.replacementText.startsWith(span.text) && intent.replacementText.length > span.text.length &&
    (sourceOperand?.kind === 'literal-string' || sourceOperand?.kind === 'hex-string')
    ? '<' + Array.from(sourceOperand.bytes, byte => byte.toString(16).padStart(2, '0')).join('') + '>'
    : undefined;
  const text = prefixOperand ? intent.replacementText.slice(span.text.length) : intent.replacementText;
  let runs: EditableGlyphRun[];
  let embeddedFont: Awaited<ReturnType<typeof findBundledTextFont>>;
  const missing = missingEditableGlyphs(text, original);
  const augmented = chosenFont ? undefined : await augmentNativeSourceFont(page, provenance.fontResourceName,
    decoder, missing, lib);
  const donor = chosenFont || augmented ? undefined : await findNativeFontDonor(page,
    provenance.fontResourceName, decoder, missing, lib, inventory);
  const imported = chosenFont || augmented || donor ? undefined : await findImportedNativeFont(page,
    provenance.fontResourceName, decoder, missing, lib, inventory);
  const recovered = augmented ?? donor ?? imported;
  if (chosenFont && isEmbeddedEditorFont(freeTextFace(chosenFont))) {
    embeddedFont = await findBundledTextFont(page.doc, baseFont, missing, chosenFont, chosenFont);
    // An explicitly selected family must not silently become Standard-14.
    if (!embeddedFont || embeddedFont.family && embeddedFont.family.id !== chosenFont) return;
  }
  // Prefer a compatible licensed font when the actual source face identifies
  // one. Standard-14 remains available when there is no suitable outline.
  const sourceFamily=inventory?.postscriptName||metadata.baseFont;
  const metricFamily=/^(?:[A-Z]{6}\+)?(?:Arial|Calibri|Cambria)/i.test(sourceFamily);
  if(!recovered && !chosenFont && metricFamily && missing.length &&
      !/[\p{M}\p{Cf}]/u.test(text)){
    embeddedFont=await findBundledTextFont(page.doc,baseFont,missing,undefined,sourceFamily);
  }
  try {
    runs = composeEditableGlyphRuns(text, original, character => recovered?.glyphs.get(character) ?? (embeddedFont ? {
      hex: Array.from(embeddedFont.font.encodeText(character).asBytes(), byte => byte.toString(16).padStart(2, '0')).join(''),
      width: embeddedFont.font.widthOfTextAtSize(character, 1),
    } : ({
      hex: Array.from(substitute.encodeText(character).asBytes(), byte => byte.toString(16).padStart(2, '0')).join(''),
      width: substitute.widthOfTextAtSize(character, 1),
    })));
  } catch {
    const missing = missingEditableGlyphs(text, original);
    // The source may itself contain a shaped ligature. Reuse it when observed,
    // but do not emit isolated substitute glyphs for a joining/combining script.
    if (!missing.length || /[\p{M}\p{Cf}]/u.test(text) ||
        missing.some(character => !/^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}]$/u.test(character))) return;
    embeddedFont = await findBundledTextFont(page.doc, baseFont, missing, intent.styleOverride?.fontFamily, sourceFamily);
    if (!embeddedFont) return;
    const { font } = embeddedFont;
    try {
      runs = composeEditableGlyphRuns(text, original, character => ({
        hex: Array.from(font.encodeText(character).asBytes(), byte => byte.toString(16).padStart(2, '0')).join(''),
        width: font.widthOfTextAtSize(character, 1),
      }));
    } catch { return; }
  }
  const font = !embeddedFont && !recovered && runs.some(run => !run.sourceFont) ? substitute : undefined;
  const embeddedFontRef = recovered?.ref ?? embeddedFont?.font.ref;
  const start = prefixOperand ? advancePt : 0;
  const end = start + runs.reduce((sum, run) => sum + run.advanceEm * baseline.unitsPerEm, 0);
  if (!Number.isFinite(end) || end <= 0) return;
  const outline = embeddedFont?.outline;
  const [left, bottom, right, top] = (donor ?? imported)?.fontBox ?? (outline
    ? [outline.bbox.minX, outline.bbox.minY, outline.bbox.maxX, outline.bbox.maxY].map(value => 1000 * value / outline.unitsPerEm)
    : substitute.font.FontBBox);
  const sourceBox = existingTextFontBox(metadata, lib);
  const box: FontBox = sourceBox ? [Math.min(left, sourceBox[0]), Math.min(bottom, sourceBox[1]),
    Math.max(right, sourceBox[2]), Math.max(top, sourceBox[3])] : [left, bottom, right, top];
  const clearance = proveEmbeddedFontExpansion(page, lib, content, show,
    [start, end], end, box);
  // A known clip/page edge can hide the new text. Try another editing
  // strategy instead of committing a result that only exists in extraction.
  if (clearance.status === 'blocked' && clearance.visibilityBoundary) return;
  if (clearance.status === 'unproved' && /clip around/.test(clearance.reason) && end > advancePt) return;
  const layoutAdvisory = [
    augmented ? 'Missing Unicode mappings recovered from original embedded font.' :
      donor ? 'Missing glyphs recovered from verified matching embedded font ' + donor.face + '.' :
      imported ? 'Missing glyphs recovered from your matching local font ' + imported.face + '.' :
      embeddedFont ? 'Missing glyphs use bundled font ' + (embeddedFont.family?.label ?? embeddedFont.font.name) + ' (' + embeddedFont.style + ').' :
      font ? 'Missing glyphs use a compatible font.' : 'Original glyphs retained.',
    clearance.status === 'clear' ? 'Original positioning preserved.' : 'Review the edited text against nearby content.',
  ].join(' ');
  const operand = '<' + (runs[0]?.hex ?? '') + '>';
  const fit: Extract<ExistingTextNativeFitDiagnostic, { status: 'fits' }> = {
    schemaVersion: 1, status: 'fits', baseFont: (donor ?? imported)?.face ?? embeddedFont?.font.name ?? (font ? baseFont : (inventory?.postscriptName || metadata.baseFont)), sourceText: span.text, replacementText: intent.replacementText,
    observedAdvancePt: span.advanceWidthPt, fontSizePt: provenance.fontSizePt,
    tolerancePt: EXISTING_TEXT_NATIVE_FIT_TOLERANCE_PT, measuredSourceWidthPt: advancePt,
    measuredReplacementWidthPt: end, observedToMetricScale: span.advanceWidthPt / advancePt,
    projectedReplacementAdvancePt: end, overflowPt: Math.max(0, end - advancePt),
    ...(clearance.status === 'clear' ? { expansionClearance: 'proved' as const } : {}),
    layoutAdvisory,
  };
  return { show, font, embeddedFontRef, operand, fit, prefixOperand, runs, leadingAdjustment, charSpacing: 0, resetWordSpacing: true };
}

/** Resolve one visible row into source shows, then plan a single replacement
 * at its original baseline. Remaining shows are removed by the stream writer. */
export async function planExistingTextRowRewrite(
  content: ExistingTextContentStreamReadResult, span: ExistingTextSpan,
  intent: ExistingTextEditIntent, page: import('pdf-lib').PDFPage, lib: Lib,
) {
  const row = resolveIndependentTextRow(content, span);
  if ('reason' in row || row.fragments.length < 2 || !intent.replacementText.trim()) return;
  if (row.fragments.some(({ show }) => show.placement.renderingMode !== 0 ||
      !isOutsideMarkedContent(content, show.placement.operationIndex) ||
      show.placement.textSpaceAdvance === null || !Number.isFinite(show.placement.textSpaceAdvance) ||
      !(show.placement.horizontalFontSize > 0))) return;
  const first = describeFragment(span, row.fragments[0], intent.replacementText);
  const metadata = extractPdfFontFromPage(page, first.show.provenance.fontResourceName, lib);
  if (!metadata) return;
  const localIntent = { ...intent, expectedText: first.span.text, sourceFragment: undefined, sourceFragments: undefined };
  const edit = await planExistingTextObjectRewrite(content, first.span, first.show.provenance, localIntent, metadata, page, lib);
  if (!edit) return;
  const fit = {
    ...edit.fit,
    sourceText: span.text, observedAdvancePt: span.advanceWidthPt,
    measuredSourceWidthPt: span.advanceWidthPt, observedToMetricScale: 1,
    overflowPt: Math.max(0, edit.fit.projectedReplacementAdvancePt - span.advanceWidthPt),
    expansionClearance: undefined,
    layoutAdvisory: 'Selected row reconstructed across ' + row.fragments.length + ' source text runs. Review spacing and nearby content.',
  };
  return { first, fragments: row.fragments, edit, fit };
}
