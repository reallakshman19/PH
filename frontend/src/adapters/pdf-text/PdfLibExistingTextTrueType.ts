import { decodeExistingTextString } from '@/core/existing-text/fontDecoding';
import { resolveIndependentTextShow } from '@/core/existing-text/independentTextShow';
import {
  EXISTING_TEXT_NATIVE_FIT_TOLERANCE_PT,
  type ExistingTextNativeFitDiagnostic,
} from '@/core/existing-text/fitTypes';
import type {
  ExistingTextContentStreamReadResult,
  ExistingTextSimpleTextOperator,
} from '@/core/existing-text/provenanceTypes';
import type { ExistingTextSpan } from '@/core/existing-text/types';
import type { PdfFontMetadata } from '@/core/pdf-fonts';

type TextShow = Extract<ReturnType<typeof resolveIndependentTextShow>, { show: unknown }>['show'];
type Selection = ReturnType<typeof resolveIndependentTextShow>;
const sourceByPage = new WeakMap<ExistingTextContentStreamReadResult, { spanKey: string; selection: Selection }>();

type TrueTypePlan =
  | {
      status: 'ready';
      show: TextShow;
      fit: Extract<ExistingTextNativeFitDiagnostic, { status: 'fits' }>;
      operand: Uint8Array;
      charSpacing?: number;
    }
  | { status: 'unavailable'; reason: string; fit?: ExistingTextNativeFitDiagnostic };

// Keep small edits within the original advance. Both limits must pass so a
// longer draft cannot crowd glyphs together or turn this into arbitrary reflow.
const MINIMUM_ADVANCE_RATIO = 0.9;
const MAX_TRACKING_REDUCTION_EM = 0.08;

export function planTrueTypeTextReplacement(
  content: ExistingTextContentStreamReadResult,
  span: ExistingTextSpan,
  provenance: ExistingTextSimpleTextOperator,
  replacementText: string,
  font: PdfFontMetadata,
): TrueTypePlan {
  // The worker reuses the read-only page object across drafts. The writer
  // supplies a separately decoded page, so it must establish its own match.
  const spanKey = JSON.stringify(span);
  let prepared = sourceByPage.get(content);
  if (prepared?.spanKey !== spanKey) {
    prepared = { spanKey, selection: resolveIndependentTextShow(content, span) };
    sourceByPage.set(content, prepared);
  }
  const source = prepared.selection;
  if ('reason' in source) return { status: 'unavailable', reason: source.reason };
  const { show } = source;
  const current = show.provenance;
  const placement = show.placement;
  if (current.streamRef !== provenance.streamRef || current.streamIndex !== provenance.streamIndex ||
      current.operatorRange.start !== provenance.operatorRange.start ||
      current.operatorRange.end !== provenance.operatorRange.end ||
      current.operandRange.start !== provenance.operandRange.start ||
      current.operandRange.end !== provenance.operandRange.end ||
      current.fontResourceName !== provenance.fontResourceName) {
    return { status: 'unavailable', reason: 'The verified font and text show differ from the selected source.' };
  }
  const decoder = content.fontDecoders?.[current.fontResourceName];
  const sourceAdvance = placement.advancePt;
  if (decoder?.codeBytes !== 1 || sourceAdvance === null || sourceAdvance <= 0 ||
      !Number.isFinite(sourceAdvance) || placement.advanceScale <= 0 || !Number.isFinite(placement.advanceScale)) {
    return { status: 'unavailable', reason: 'The TrueType code mapping or glyph advances could not be verified.' };
  }

  const operand = show.operation.operands[0];
  const pieces = operand.kind === 'array' ? operand.items : [operand];
  const observedCodes = new Set<number>();
  for (const piece of pieces) {
    if (piece.kind !== 'literal-string' && piece.kind !== 'hex-string') continue;
    const decoded = decodeExistingTextString(piece.bytes, decoder);
    if (!decoded) return { status: 'unavailable', reason: 'The selected TrueType glyph codes could not be decoded.' };
    for (const code of decoded.codes) observedCodes.add(code);
  }

  const codesByCharacter = new Map<string, number>();
  for (const [code, text] of decoder.toUnicode) {
    const width = decoder.widths.get(code);
    const mappedByFont = font.cMap?.codeSpaceBytes === 1 && font.cMap.cidToUnicode.get(code) === text;
    if (width === undefined || !Number.isFinite(width) || width <= 0 ||
        (!observedCodes.has(code) && !mappedByFont) || code < 0 || code > 255) continue;
    if (!codesByCharacter.has(text) || observedCodes.has(code)) codesByCharacter.set(text, code);
  }

  const fitBase = {
    schemaVersion: 1 as const,
    baseFont: font.baseFont,
    sourceText: span.text,
    replacementText,
    observedAdvancePt: span.advanceWidthPt,
    fontSizePt: provenance.fontSizePt,
    tolerancePt: EXISTING_TEXT_NATIVE_FIT_TOLERANCE_PT,
  };
  const missing = new Set<string>();
  const encoded: number[] = [];
  for (const character of replacementText) {
    const code = codesByCharacter.get(character);
    if (code === undefined) missing.add(character);
    else encoded.push(code);
  }
  if (missing.size > 0) {
    return {
      status: 'unavailable',
      reason: 'The embedded font lacks verified codes for some replacement characters.',
      fit: { ...fitBase, status: 'unmeasurable', reason: 'MISSING_SUBSET_GLYPHS', missingCharacters: [...missing] },
    };
  }

  const firstString = pieces.findIndex((piece) => piece.kind !== 'number');
  const lastString = pieces.findLastIndex((piece) => piece.kind !== 'number');
  const exteriorAdjustment = pieces.reduce((advance, piece, index) =>
    piece.kind === 'number' && (index < firstString || index > lastString)
      ? advance - piece.value * span.horizontalScalePt / 1000
      : advance,
  0);
  const sourceTextAdvance = sourceAdvance - exteriorAdjustment;
  const replacementAdvance = encoded.reduce((advance, code) =>
    advance + (decoder.widths.get(code) ?? 0) * span.horizontalScalePt +
      (placement.charSpacing + (code === 0x20 ? placement.wordSpacing : 0)) * placement.advanceScale,
  0);
  const allowedAdvance = Math.min(sourceTextAdvance, span.advanceWidthPt);
  if (!Number.isFinite(allowedAdvance) || allowedAdvance <= 0 ||
      !Number.isFinite(replacementAdvance) || replacementAdvance < 0) {
    return { status: 'unavailable', reason: 'The selected TrueType advance is outside the supported range.' };
  }

  const overflow = Math.max(0, replacementAdvance - allowedAdvance);
  const trackingReduction = overflow > 0 && encoded.length > 1 ? overflow / (encoded.length - 1) : 0;
  const fits = overflow <= 1e-7 || (trackingReduction > 0 &&
    allowedAdvance / replacementAdvance >= MINIMUM_ADVANCE_RATIO &&
    trackingReduction <= span.horizontalScalePt * MAX_TRACKING_REDUCTION_EM &&
    placement.charSpacing - trackingReduction / placement.advanceScale >=
      -span.horizontalScalePt * MAX_TRACKING_REDUCTION_EM / placement.advanceScale);
  const measured = {
    ...fitBase,
    measuredSourceWidthPt: sourceTextAdvance,
    measuredReplacementWidthPt: replacementAdvance,
    observedToMetricScale: span.advanceWidthPt / sourceTextAdvance,
  };
  if (!fits) {
    return {
      status: 'unavailable',
      reason: 'The replacement needs more width than the selected text can provide.',
      fit: { ...measured, status: 'overflows', projectedReplacementAdvancePt: replacementAdvance, overflowPt: overflow },
    };
  }

  const hex = encoded.map((code) => code.toString(16).padStart(2, '0')).join('');
  return {
    status: 'ready',
    show,
    operand: new TextEncoder().encode(`<${hex}>`),
    charSpacing: trackingReduction > 0 ? placement.charSpacing - trackingReduction / placement.advanceScale : undefined,
    fit: {
      ...measured,
      status: 'fits',
      projectedReplacementAdvancePt: trackingReduction > 0 ? allowedAdvance : replacementAdvance,
      overflowPt: 0,
      ...(trackingReduction > 0 ? { letterSpacingReductionPt: trackingReduction } : {}),
    },
  };
}
