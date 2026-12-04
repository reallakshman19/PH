import { getExistingTextPageProgram } from '@/core/existing-text/existingTextPageProgram';
import { isCardinalRotatedTextMatrix, isRotatedNativePrefixIntent } from '@/core/existing-text/rotatedTextGeometry';
import { decodeExistingTextString } from '@/core/existing-text/fontDecoding';
import { resolveIndependentTextShow } from '@/core/existing-text/independentTextShow';
import {
  proveNativeTextClearance, type FontBox, type NativeTextClearance, type NativeTextPaintResources, type PageRect,
} from '@/core/existing-text/nativeTextClearance';
import type { PdfContentOperand, PdfContentTransform } from '@/core/pdf-content-stream';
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
import { existingTextFontBox } from './PdfLibExistingTextFont';
import { trueTypeHasEmptySpaceOutline } from './verifiedTrueTypeSpace';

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
export const MINIMUM_ADVANCE_RATIO = 0.9;
export const MAX_TRACKING_REDUCTION_EM = 0.08;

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
  const sourceRotated = Math.abs(Math.atan2(show.renderMatrix[1], show.renderMatrix[0])) > Math.PI / 360;
  const rotatedUnsupported = () => ({
    status: 'unavailable' as const,
    reason: 'Exact rotated editing only supports removing the end of one isolated, cardinal-rotated TrueType label.',
  });
  if (sourceRotated && (!isRotatedNativePrefixIntent(span, { replacementText }) ||
    !isCardinalRotatedTextMatrix(show.renderMatrix) || current.operator !== 'Tj' ||
    placement.renderingMode !== 0 || show.restoreLineMatrix ||
    !isOutsideMarkedContent(content, placement.operationIndex))) return rotatedUnsupported();

  const decoder = content.fontDecoders?.[current.fontResourceName];
  const sourceAdvance = placement.advancePt;
  if (decoder?.codeBytes !== 1 || sourceAdvance === null || sourceAdvance <= 0 ||
      !Number.isFinite(sourceAdvance) || placement.advanceScale <= 0 || !Number.isFinite(placement.advanceScale)) {
    return { status: 'unavailable', reason: 'The TrueType code mapping or glyph advances could not be verified.' };
  }

  const operand = show.operation.operands[0];
  const pieces = operand.kind === 'array' ? operand.items : [operand];
  const observedCodes = new Set<number>();
  const sourceCodes: number[] = [];
  let decodedSourceText = '';
  for (const piece of pieces) {
    if (piece.kind !== 'literal-string' && piece.kind !== 'hex-string') continue;
    const decoded = decodeExistingTextString(piece.bytes, decoder);
    if (!decoded) return { status: 'unavailable', reason: 'The selected TrueType glyph codes could not be decoded.' };
    decodedSourceText += decoded.text;
    for (const code of decoded.codes) sourceCodes.push(code);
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
  const glyphAdvance = (code: number) => (decoder.widths.get(code) ?? 0) * span.horizontalScalePt +
    (placement.charSpacing + (code === 0x20 ? placement.wordSpacing : 0)) * placement.advanceScale;
  const fitWithOriginalSpacing = (operand: Uint8Array, advance: number, clear = false): TrueTypePlan => ({
    status: 'ready', show, operand,
    fit: {
      ...fitBase, status: 'fits', measuredSourceWidthPt: sourceTextAdvance,
      measuredReplacementWidthPt: advance, observedToMetricScale: span.advanceWidthPt / sourceTextAdvance,
      projectedReplacementAdvancePt: advance, overflowPt: 0,
      ...(clear ? { expansionClearance: 'proved' as const } : {}),
    },
  });
  const { origins: replacementOrigins, advance: replacementAdvance } = measureGlyphs(encoded, glyphAdvance);
  const allowedAdvance = Math.min(sourceTextAdvance, span.advanceWidthPt);
  if (!Number.isFinite(allowedAdvance) || allowedAdvance <= 0 ||
      !Number.isFinite(replacementAdvance) || replacementAdvance < 0) {
    return { status: 'unavailable', reason: 'The selected TrueType advance is outside the supported range.' };
  }

  const sourceOperand = show.stream.decodedBytes.subarray(current.operandRange.start, current.operandRange.end);
  if (decodedSourceText === span.text && encoded.length > 0 && replacementText.length < span.text.length &&
      sourceCodes.slice(0, encoded.length).map((code) => decoder.toUnicode.get(code)).join('') === replacementText) {
    const prefix = retainSourcePrefix(sourceOperand, pieces.slice(firstString, lastString + 1),
      encoded.length, glyphAdvance, span.horizontalScalePt);
    if (prefix) return fitWithOriginalSpacing(prefix.operand, prefix.advance);
  }

  if (sourceRotated) return rotatedUnsupported();

  const overflow = Math.max(0, replacementAdvance - allowedAdvance);
  const canProveGeometry = overflow > 1e-7 && font.descriptor?.fontBBox;
  let appendClearance: NativeTextClearance | undefined;
  if (font.descriptor?.fontBBox && decodedSourceText === span.text &&
      replacementText.startsWith(span.text) && replacementText.length > span.text.length && sourceTextAdvance > 0) {
    // Glyphs already present stay at their original positions, including TJ
    // adjustments within the source. Only the added ink needs new clearance.
    const addedCodes = encoded.slice(Array.from(span.text).length);
    const { origins, advance } = measureGlyphs(addedCodes, glyphAdvance, sourceTextAdvance);
    appendClearance = proveEmbeddedFontExpansion(page, lib, content, show, origins, advance);
    if (appendClearance.status === 'clear') {
      const operand = current.operator === 'TJ'
        ? appendOperandBytes(sourceOperand, ` <${hexCodes(addedCodes)}>`)
        : appendOperandBytes(new Uint8Array(), `<${hexCodes(sourceCodes)}${hexCodes(addedCodes)}>`);
      return fitWithOriginalSpacing(operand, advance, true);
    }
  }
  const trackingReduction = overflow > 0 && encoded.length > 1 ? overflow / (encoded.length - 1) : 0;
  const geometry = canProveGeometry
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
    const obstruction = appendClearance?.status === 'blocked' ? appendClearance : geometry;
    return {
      status: 'unavailable',
      reason: obstruction?.reason ?? 'The replacement needs more width than the selected text can provide.',
      ...(obstruction?.status === 'blocked' ? { blockedByGeometry: true } : {}),
      fit: { ...measured, status: 'overflows', projectedReplacementAdvancePt: replacementAdvance, overflowPt: overflow },
    };
  }

  const hex = hexCodes(encoded);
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
      ...(geometry?.status === 'clear' ? { expansionClearance: 'proved' as const } : {}),
    },
  };
}

// Do not leave an enclosing accessibility/ActualText value referring to
// the removed characters; this edit only writes the one text-show operand.
export function isOutsideMarkedContent(content: ExistingTextContentStreamReadResult, targetIndex: number): boolean {
  const program = getExistingTextPageProgram(content);
  if (!program) return false;
  let depth = 0;
  for (let index = 0; index < targetIndex; index += 1) {
    const { operator } = program.operations[index];
    if (operator === 'BDC' || operator === 'BMC') depth += 1;
    else if (operator === 'EMC') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function retainSourcePrefix(
  source: Uint8Array,
  pieces: readonly PdfContentOperand[],
  count: number,
  glyphAdvance: (code: number) => number,
  horizontalScalePt: number,
): { operand: Uint8Array; advance: number } | undefined {
  const origin = pieces[0]?.rawStart;
  if (origin === undefined) return;
  let remaining = count;
  let advance = 0;
  for (const piece of pieces) {
    if (piece.kind === 'number') {
      advance -= piece.value * horizontalScalePt / 1000;
      continue;
    }
    if ((piece.kind !== 'literal-string' && piece.kind !== 'hex-string') ||
        piece.rawStart === undefined || piece.rawEnd === undefined) return;
    const codes = piece.bytes.subarray(0, remaining);
    for (const code of codes) advance += glyphAdvance(code);
    remaining -= codes.length;
    if (remaining === 0) {
      if (!Number.isFinite(advance) || advance <= 0) return;
      const operand = codes.length === piece.bytes.length
        ? source.subarray(0, piece.rawEnd - origin)
        : appendOperandBytes(source.subarray(0, piece.rawStart - origin), `<${hexCodes(codes)}>`);
      return { operand, advance };
    }
  }
}

function appendOperandBytes(source: Uint8Array, extra: string): Uint8Array {
  const suffix = new TextEncoder().encode(extra);
  const operand = new Uint8Array(source.length + suffix.length);
  operand.set(source);
  operand.set(suffix, source.length);
  return operand;
}

function measureGlyphs(codes: readonly number[], measure: (code: number) => number, start = 0) {
  const origins: [number, number] = [start, start];
  let advance = start;
  for (const code of codes) {
    origins[0] = Math.min(origins[0], advance);
    origins[1] = Math.max(origins[1], advance);
    advance += measure(code);
  }
  return { origins, advance };
}

function hexCodes(codes: Iterable<number>): string {
  return Array.from(codes, (code) => code.toString(16).padStart(2, '0')).join('');
}

export function proveEmbeddedFontExpansion(
  page: PdfPage,
  lib: PdfLibNamespace,
  content: ExistingTextContentStreamReadResult,
  show: TextShow,
  origins: [number, number],
  advance: number,
  replacementFontBox?: FontBox,
  verifiedTextInk?: ReadonlyMap<number, PageRect | null>,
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
    const box = existingTextFontBox(metadata, lib);
    if (box) fontBoxes.set(name, box);
  }
  return proveNativeTextClearance({
    content, target: show, replacementOriginsPt: origins, replacementAdvancePt: advance, pageBox, annotations, fontBoxes,
    resources: readPaintResources(page, lib), replacementFontBox, verifiedTextInk,
  });
}

export function readPaintResources(page: PdfPage, lib: PdfLibNamespace): NativeTextPaintResources {
  const name = lib.PDFName.of;
  const resources = page.node.Resources();
  const opaqueGraphicsStates = new Set<string>();
  const xObjects = new Map<string, { bounds: PageRect; matrix: PdfContentTransform }>();
  const states = resources?.lookup(name('ExtGState'));
  if (states instanceof lib.PDFDict) {
    for (const key of states.keys()) {
      const state = states.lookup(key);
      if (!(state instanceof lib.PDFDict)) continue;
      if (state.keys().every((property) => {
        const value = state.lookup(property);
        switch (property.decodeText()) {
          case 'Type': return value === name('ExtGState');
          case 'BM': return value === name('Normal');
          case 'CA':
          case 'ca': return value instanceof lib.PDFNumber && value.asNumber() === 1;
          default: return false;
        }
      })) opaqueGraphicsStates.add(key.decodeText());
    }
  }
  const objects = resources?.lookup(name('XObject'));
  if (objects instanceof lib.PDFDict) {
    for (const key of objects.keys()) {
      const object = objects.lookup(key);
      if (!(object instanceof lib.PDFRawStream)) continue;
      const type = object.dict.lookup(name('Subtype'));
      let matrix: PdfContentTransform = [1, 0, 0, 1, 0, 0];
      if (type === name('Image')) {
        xObjects.set(key.decodeText(), { bounds: { left: 0, bottom: 0, right: 1, top: 1 }, matrix });
        continue;
      }
      if (type !== name('Form')) continue;
      const box = readNumbers(object.dict.lookup(name('BBox')), 4);
      if (!box) continue;
      const [left, bottom, right, top] = box;
      if (left >= right || bottom >= top) continue;
      const formMatrix = object.dict.lookup(name('Matrix'));
      if (formMatrix !== undefined) {
        const values = readNumbers(formMatrix, 6);
        if (!values) continue;
        matrix = values as PdfContentTransform;
      }
      xObjects.set(key.decodeText(), { bounds: { left, bottom, right, top }, matrix });
    }
  }
  const blankSpace = new Map<string, boolean>();
  return {
    opaqueGraphicsStates, xObjects,
    hasVerifiedBlankWinAnsiSpace(fontResourceName) {
      const key = fontResourceName.replace(/^\//, '');
      const cached = blankSpace.get(key);
      if (cached !== undefined) return cached;
      const proved = verifyEmbeddedSpace(key);
      blankSpace.set(key, proved);
      return proved;
    },
  };

  function verifyEmbeddedSpace(key: string): boolean {
    const fonts = resources?.lookup(name('Font'));
    const font = fonts instanceof lib.PDFDict ? fonts.lookup(name(key)) : undefined;
    if (!(font instanceof lib.PDFDict) || font.lookup(name('Subtype')) !== name('TrueType') ||
        font.lookup(name('Encoding')) !== name('WinAnsiEncoding')) return false;
    const first = font.lookup(name('FirstChar'));
    const last = font.lookup(name('LastChar'));
    if (!(first instanceof lib.PDFNumber) || !(last instanceof lib.PDFNumber) ||
        first.asNumber() > 32 || last.asNumber() < 32) return false;
    const descriptor = font.lookup(name('FontDescriptor'));
    if (!(descriptor instanceof lib.PDFDict) || descriptor.has(name('FontFile')) ||
        descriptor.has(name('FontFile3'))) return false;
    const flags = descriptor.lookup(name('Flags'));
    if (!(flags instanceof lib.PDFNumber) || !Number.isSafeInteger(flags.asNumber()) ||
        (flags.asNumber() & (4 | 32)) !== 32) return false; // Nonsymbolic, not symbolic.
    const stream = descriptor.lookup(name('FontFile2'));
    if (!(stream instanceof lib.PDFRawStream)) return false;
    const length = stream.dict.lookup(name('Length1'));
    if (!(length instanceof lib.PDFNumber) || length.asNumber() <= 0 ||
        length.asNumber() > 4 * 1024 * 1024) return false;
    try {
      const bytes = lib.decodePDFRawStream(stream).decode();
      return bytes.byteLength === length.asNumber() && trueTypeHasEmptySpaceOutline(bytes);
    } catch {
      return false;
    }
  }

  function readNumbers(value: unknown, count: number): number[] | undefined {
    if (!(value instanceof lib.PDFArray) || value.size() !== count) return;
    const numbers = Array.from({ length: count }, (_, index) => {
      const part = value.lookup(index);
      return part instanceof lib.PDFNumber ? part.asNumber() : NaN;
    });
    return numbers.every(Number.isFinite) ? numbers : undefined;
  }
}
