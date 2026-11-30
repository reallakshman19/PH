import { decodeExistingTextString } from '@/core/existing-text/fontDecoding';
import { resolveIndependentTextShow } from '@/core/existing-text/independentTextShow';
import { proveNativeTextClearance, type FontBox, type NativeTextClearance, type PageRect } from '@/core/existing-text/nativeTextClearance';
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
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { extractAllPageFonts } from './PdfLibFontExtractor';

type TextShow = Extract<ReturnType<typeof resolveIndependentTextShow>, { show: unknown }>['show'];
type Selection = ReturnType<typeof resolveIndependentTextShow>;
type PdfLibNamespace = Awaited<ReturnType<typeof pdfLib>>;
type PdfPage = import('pdf-lib').PDFPage;
const sourceByPage = new WeakMap<ExistingTextContentStreamReadResult, { spanKey: string; selection: Selection }>();

type TrueTypePlan =
  | {
      status: 'ready';
      show: TextShow;
      fit: Extract<ExistingTextNativeFitDiagnostic, { status: 'fits' }>;
      operand: Uint8Array;
      charSpacing?: number;
    }
  | { status: 'unavailable'; reason: string; fit?: ExistingTextNativeFitDiagnostic; blockedByGeometry?: true };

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
  page: PdfPage,
  lib: PdfLibNamespace,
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
  const replacementOrigins: [number, number] = [0, 0];
  let replacementAdvance = 0;
  for (const code of encoded) {
    replacementOrigins[0] = Math.min(replacementOrigins[0], replacementAdvance);
    replacementOrigins[1] = Math.max(replacementOrigins[1], replacementAdvance);
    replacementAdvance += (decoder.widths.get(code) ?? 0) * span.horizontalScalePt +
      (placement.charSpacing + (code === 0x20 ? placement.wordSpacing : 0)) * placement.advanceScale;
  }
  const allowedAdvance = Math.min(sourceTextAdvance, span.advanceWidthPt);
  if (!Number.isFinite(allowedAdvance) || allowedAdvance <= 0 ||
      !Number.isFinite(replacementAdvance) || replacementAdvance < 0) {
    return { status: 'unavailable', reason: 'The selected TrueType advance is outside the supported range.' };
  }

  const overflow = Math.max(0, replacementAdvance - allowedAdvance);
  const trackingReduction = overflow > 0 && encoded.length > 1 ? overflow / (encoded.length - 1) : 0;
  const geometry = overflow > 1e-7 && font.descriptor?.fontBBox
    ? proveEmbeddedFontExpansion(page, lib, content, show, replacementOrigins, replacementAdvance)
    : undefined;
  const tightenedFit = trackingReduction > 0 &&
    allowedAdvance / replacementAdvance >= MINIMUM_ADVANCE_RATIO &&
    trackingReduction <= span.horizontalScalePt * MAX_TRACKING_REDUCTION_EM &&
    placement.charSpacing - trackingReduction / placement.advanceScale >=
      -span.horizontalScalePt * MAX_TRACKING_REDUCTION_EM / placement.advanceScale;
  const fits = overflow <= 1e-7 || geometry?.status === 'clear' || tightenedFit;
  const measured = {
    ...fitBase,
    measuredSourceWidthPt: sourceTextAdvance,
    measuredReplacementWidthPt: replacementAdvance,
    observedToMetricScale: span.advanceWidthPt / sourceTextAdvance,
  };
  if (!fits) {
    return {
      status: 'unavailable',
      reason: geometry?.reason ?? 'The replacement needs more width than the selected text can provide.',
      ...(geometry?.status === 'blocked' ? { blockedByGeometry: true } : {}),
      fit: { ...measured, status: 'overflows', projectedReplacementAdvancePt: replacementAdvance, overflowPt: overflow },
    };
  }

  const hex = encoded.map((code) => code.toString(16).padStart(2, '0')).join('');
  const reduceSpacing = geometry?.status !== 'clear' && tightenedFit;
  return {
    status: 'ready',
    show,
    operand: new TextEncoder().encode(`<${hex}>`),
    charSpacing: reduceSpacing ? placement.charSpacing - trackingReduction / placement.advanceScale : undefined,
    fit: {
      ...measured,
      status: 'fits',
      projectedReplacementAdvancePt: reduceSpacing ? allowedAdvance : replacementAdvance,
      overflowPt: 0,
      ...(reduceSpacing ? { letterSpacingReductionPt: trackingReduction } : {}),
    },
  };
}

function proveEmbeddedFontExpansion(
  page: PdfPage,
  lib: PdfLibNamespace,
  content: ExistingTextContentStreamReadResult,
  show: TextShow,
  origins: [number, number],
  advance: number,
): NativeTextClearance {
  const userUnit = page.node.lookup(lib.PDFName.of('UserUnit'));
  if (userUnit !== undefined && (!(userUnit instanceof lib.PDFNumber) || userUnit.asNumber() !== 1)) {
    return { status: 'unproved', reason: 'The PDF page uses a unit scale that could not be verified for this edit.' };
  }
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const pageBox = { left: Math.max(media.x, crop.x), bottom: Math.max(media.y, crop.y),
    right: Math.min(media.x + media.width, crop.x + crop.width),
    top: Math.min(media.y + media.height, crop.y + crop.height) };

  const annotations: PageRect[] = [];
  const entries = page.node.Annots();
  for (let index = 0; entries && index < entries.size(); index += 1) {
    const entry = entries.lookup(index);
    const bounds = entry instanceof lib.PDFDict ? entry.lookup(lib.PDFName.of('Rect')) : null;
    if (!(bounds instanceof lib.PDFArray) || bounds.size() !== 4) {
      return { status: 'unproved', reason: 'A page annotation has no verified bounds.' };
    }
    const parts = Array.from({ length: 4 }, (_, index) => {
      const part = bounds.lookup(index);
      return part instanceof lib.PDFNumber ? part.asNumber() : NaN;
    });
    if (!parts.every(Number.isFinite)) {
      return { status: 'unproved', reason: 'A page annotation has no verified bounds.' };
    }
    const [x1, y1, x2, y2] = parts;
    annotations.push({ left: Math.min(x1, x2), bottom: Math.min(y1, y2), right: Math.max(x1, x2), top: Math.max(y1, y2) });
  }

  const fontBoxes = new Map<string, FontBox>();
  for (const [name, metadata] of extractAllPageFonts(page, lib)) {
    if (metadata.descriptor?.fontBBox) fontBoxes.set(name, metadata.descriptor.fontBBox);
  }
  return proveNativeTextClearance({
    content, target: show, replacementOriginsPt: origins, replacementAdvancePt: advance, pageBox, annotations, fontBoxes,
  });
}
