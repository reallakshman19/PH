import { isNativeTextRow, listNativeTextRowItems, nativeTextRowId } from './nativeTextRows';
import { findNativeTextSource, nativeTextSpanId, physicalNativeTextSource } from './nativeTextSourceCatalog';
import type { PdfContentOperation, PdfContentTransform } from '@/core/pdf-content-stream';
import { getExistingTextPageProgram } from './existingTextPageProgram';
import { normalizeExistingTextForMatch } from './fontDecoding';
import { buildExistingTextSpan } from './model';
import type { ExistingTextPageSpaceCandidate, ExistingTextShowPlacement } from './pageSpaceTextWalker';
import type {
  ExistingTextContentStreamReadResult,
  ExistingTextDecodedContentStream,
  ExistingTextSimpleTextOperator,
} from './provenanceTypes';
import type { ExistingTextFragmentRange, ExistingTextSpan } from './types';

type PageProgram = NonNullable<ReturnType<typeof getExistingTextPageProgram>>;
const POSITION_TOLERANCE_PT = 0.05;
// A PDF producer may round each separately positioned fragment even
// when PDF.js exposes them together as one row. This bound is only for
// the joins inside the otherwise exact row; other paint checks stay strict.
const MAX_ROW_JOIN_OVERLAP_PT = 0.1;
// A narrow word gap may produce one displayed space without a PDF glyph.
// Keep this well above tracking adjustments and inside the existing join cap.
const MIN_POSITIONED_WORD_GAP_EM = 0.2;
const MAX_ROW_SHOWS = 64;
const textShowOperators = new Set(['Tj', 'TJ', "'", '"']);

export interface IndependentTextShow {
  stream: ExistingTextDecodedContentStream;
  provenance: ExistingTextSimpleTextOperator;
  operation: PdfContentOperation;
  placement: ExistingTextShowPlacement;
  renderMatrix: PdfContentTransform;
  start: number;
  end: number;
  restoreLineMatrix: boolean;
  resumeCursorAdjustment?: number;
}

export function resolveIndependentTextShow(
  content: ExistingTextContentStreamReadResult,
  span: ExistingTextSpan,
): { show: IndependentTextShow } | { reason: string } {
  if (!content.complete || content.streams.length === 0) {
    return { reason: 'The selected page content could not be read in full.' };
  }

  const program = getExistingTextPageProgram(content);
  if (!program) return { reason: 'The selected page has an unsupported text program.' };
  if (span.nativeRow) return { reason: 'The selected native row contains multiple physical text shows.' };
  if (span.nativeSource) return resolveBoundSource(content, program, span);
  const matches = exactShows(program, span);
  if (matches.length !== 1) {
    return { reason: 'The selected text could not be matched to exactly one PDF text show.' };
  }
  return materializeShow(content, program, matches[0], span.text);
}

export interface ExistingTextRowFragment {
  show: IndependentTextShow;
  range: ExistingTextFragmentRange;
}

export function resolveIndependentTextRow(
  content: ExistingTextContentStreamReadResult,
  span: ExistingTextSpan,
): { fragments: readonly ExistingTextRowFragment[] } | { reason: string } {
  const program = getExistingTextPageProgram(content);
  if (!program) return { reason: 'The selected page content could not be read in full.' };
  if (span.nativeRow) return resolveBoundRow(content, program, span);
  if (span.nativeSource) {
    const result = resolveBoundSource(content, program, span);
    return 'reason' in result ? result : { fragments: [{ show: result.show, range: { start: 0, end: span.text.length } }] };
  }
  const exact = exactShows(program, span);
  if (exact.length > 0) {
    if (exact.length !== 1) return { reason: 'More than one PDF text show matches the selected row.' };
    const result = materializeShow(content, program, exact[0], span.text);
    return 'reason' in result ? result : { fragments: [{ show: result.show, range: { start: 0, end: span.text.length } }] };
  }

  const [a, b, c, d, ox, oy] = span.transform;
  const sx = Math.hypot(a, b);
  if (!(sx > 0 && a*d-b*c !== 0 && span.advanceWidthPt > 0)) {
    return { reason: 'The selected row has no usable baseline.' };
  }
  const project = (matrix: readonly number[]) => {
    const dx = matrix[4] - ox;
    const dy = matrix[5] - oy;
    return { along: (dx*a + dy*b)/sx, across: (-dx*b + dy*a)/sx };
  };
  const x = 0, y = 0, right = span.advanceWidthPt;
  const matches: Array<Array<{ candidate: ExistingTextPageSpaceCandidate; range: ExistingTextFragmentRange }>> = [];
  const compatible = (candidate: ExistingTextPageSpaceCandidate) =>
    candidate.renderMatrix.slice(0, 4).every((value, index) => near(value, span.transform[index])) &&
    near(project(candidate.renderMatrix).across, y);

  for (const [index, first] of program.shows.entries()) {
    if (!near(project(first.renderMatrix).along, x) || !compatible(first)) continue;
    const row: typeof matches[number] = [];
    let end = 0;
    let previousRight = x;
    let previousOperatorIndex: number | undefined;
    for (const candidate of program.shows.slice(index, index + MAX_ROW_SHOWS)) {
      const startX = project(candidate.renderMatrix).along;
      const placement = candidate.placement;
      const advance = placement?.advancePt;
      const gap = startX - previousRight;
      if (!placement || !compatible(candidate) ||
          typeof advance !== 'number' || !Number.isFinite(advance) || advance <= 0 ||
          gap < -MAX_ROW_JOIN_OVERLAP_PT || gap > sx / 2 || !candidate.text) break;

      // Preserve offsets in the displayed row, but never attribute an inferred
      // separator to either source show. It cannot be edited as a PDF glyph.
      let start = end;
      if (!span.text.startsWith(candidate.text, start)) {
        if (row.length === 0 || span.direction !== 'ltr' || gap < sx * MIN_POSITIONED_WORD_GAP_EM ||
            span.text[start] !== ' ' || /\s/u.test(span.text[start - 1] ?? '') ||
            /^\s/u.test(candidate.text) || !span.text.startsWith(candidate.text, start + 1)) break;
        start += 1;
      }
      if (previousOperatorIndex !== undefined &&
          program.operations.slice(previousOperatorIndex + 1, placement.operationIndex)
            .some(({ operator, operands }) => textShowOperators.has(operator) &&
              !(operator === 'TJ' && operands.length === 1 && operands[0].kind === 'array' &&
                operands[0].items.every((item) => item.kind === 'number')))) break;

      const range = { start, end: start + candidate.text.length };
      row.push({ candidate, range });
      end = range.end;
      previousRight = startX + advance;
      previousOperatorIndex = placement.operationIndex;
      if (end === span.text.length) {
        if (row.length > 1 && near(previousRight, right)) matches.push(row);
        break;
      }
    }
  }
  if (matches.length !== 1) {
    return { reason: 'The selected row could not be matched to a unique sequence of PDF text shows.' };
  }

  const members = new Set(matches[0].map(({ candidate }) => candidate));
  if (program.shows.some((show) => {
    const start = project(show.renderMatrix).along;
    const advance = show.placement?.advancePt;
    return !members.has(show) && near(project(show.renderMatrix).across, y) &&
      start < right - POSITION_TOLERANCE_PT &&
      (start >= x - POSITION_TOLERANCE_PT || (advance != null && start + advance > x + POSITION_TOLERANCE_PT));
  })) {
    return { reason: 'Another PDF text show overlaps the selected row.' };
  }

  const fragments: ExistingTextRowFragment[] = [];
  for (const { candidate, range } of matches[0]) {
    const part = materializeShow(content, program, candidate, candidate.text);
    if ('reason' in part) return part;
    fragments.push({ show: part.show, range });
  }
  return { fragments };
}

/** Project a row edit onto one proved show, keeping the surrounding shows byte-identical. */
export function projectNativeTextFragmentEdit(
  content: ExistingTextContentStreamReadResult,
  row: ExistingTextSpan,
  draft: string,
) {
  const source = resolveIndependentTextRow(content, row);
  if ('reason' in source) return source;
  const matching = source.fragments.flatMap(({ show, range }) => {
    if (source.fragments.length < 2 || !show.provenance.decodedText.trim()) return [];
    const prefix = row.text.slice(0, range.start);
    const suffix = row.text.slice(range.end);
    if (draft.length < prefix.length + suffix.length || !draft.startsWith(prefix) || !draft.endsWith(suffix)) return [];
    const replacementText = draft.slice(prefix.length, draft.length - suffix.length);
    return replacementText !== show.provenance.decodedText ? [{ show, range, replacementText }] : [];
  });
  if (matching.length !== 1) {
    return { reason: 'Change one text fragment at a time in this row. The surrounding text must stay in place.' };
  }
  return describeFragment(row, matching[0], matching[0].replacementText);
}

export const MAX_ATOMIC_TEXT_FRAGMENTS = 8;

/** Preserve the logical index-to-show mapping, including separators that
 * the PDF viewer inferred from positioning rather than from a PDF glyph. */
export function projectNativeTextFragmentsEdit(
  content: ExistingTextContentStreamReadResult, row: ExistingTextSpan, draft: string,
) {
  const source = resolveIndependentTextRow(content, row);
  if ('reason' in source) return source;
  if (row.text.length !== draft.length) {
    return { reason: 'Edits across multiple text fragments must keep each fragment in its original slot.' };
  }
  const changes = [];
  let previousEnd = 0;
  for (const fragment of source.fragments) {
    const { start, end } = fragment.range;
    if (row.text.slice(previousEnd, start) !== draft.slice(previousEnd, start)) {
      return { reason: 'The space between PDF text fragments is not an editable glyph.' };
    }
    previousEnd = end;
    const replacement = draft.slice(start, end);
    if (replacement === row.text.slice(start, end)) continue;
    if (!replacement.trim() || !fragment.show.provenance.decodedText.trim()) {
      return { reason: 'A multi-fragment edit cannot replace an entire text slot with whitespace.' };
    }
    changes.push(describeFragment(row, fragment, replacement));
  }
  if (row.text.slice(previousEnd) !== draft.slice(previousEnd) || changes.length < 2 || changes.length > MAX_ATOMIC_TEXT_FRAGMENTS) {
    return { reason: 'The edit does not map to two to eight independently positioned fragments.' };
  }
  return { changes };
}

export function describeFragment(row: ExistingTextSpan, { show, range }: ExistingTextRowFragment, replacementText: string) {
  const member = row.nativeRow?.find(item => item.range.start === range.start && item.range.end === range.end);
  const span = buildExistingTextSpan(row, {
    ...(member ? { nativeSource: member.source } : {}),
    sourceIndex: row.sourceIndex,
    text: show.provenance.decodedText,
    transform: show.renderMatrix,
    width: show.placement.advancePt!,
    height: Math.hypot(show.renderMatrix[2], show.renderMatrix[3]),
    fontName: member ? show.provenance.fontResourceName : row.fontName,
    direction: row.direction,
    hasEol: row.hasEol,
  });
  return { show, range, span, replacementText };
}

/** Re-derive the source grouping from the current source program, not from
 * displayed text. A stale, missing, reordered or substituted member cannot
 * select a different row. Materialize every member before writing any. */
function resolveBoundRow(
  content: ExistingTextContentStreamReadResult, program: PageProgram, span: ExistingTextSpan,
): { fragments: readonly ExistingTextRowFragment[] } | { reason: string } {
  const members = span.nativeRow;
  const reason = 'The selected native row no longer matches its physical source members.';
  if (!isNativeTextRow(members) || !span.nativeSource ||
      span.id !== nativeTextRowId(members) ||
      nativeTextSpanId(span.nativeSource) !== nativeTextSpanId(members[0].source)) return { reason };
  const canonical = listNativeTextRowItems(content, span).find(item =>
    item.nativeRow && nativeTextRowId(item.nativeRow) === span.id);
  if (!canonical || canonical.text !== span.text || canonical.width !== span.advanceWidthPt ||
      canonical.height !== span.sourceHeightPt ||
      !canonical.transform.every((v, i) => v === span.transform[i])) return { reason };
  const fragments: ExistingTextRowFragment[] = [];
  for (const { source, range } of members) {
    const record = findNativeTextSource(content, program, span, source);
    if (!record || record.candidate.text !== span.text.slice(range.start, range.end)) return { reason };
    const part = materializeShow(content, program, record.candidate, record.candidate.text);
    if ('reason' in part) return part;
    fragments.push({ show: part.show, range });
  }
  return { fragments };
}

function resolveBoundSource(
  content: ExistingTextContentStreamReadResult, program: PageProgram, span: ExistingTextSpan,
): { show: IndependentTextShow } | { reason: string } {
  const record = span.nativeSource && findNativeTextSource(content, program, span, span.nativeSource);
  if (!record || !span.nativeSource || span.id !== nativeTextSpanId(span.nativeSource) || record.candidate.text !== span.text ||
      !record.candidate.renderMatrix.every((value, index) => value === span.transform[index])) {
    return { reason: 'The selected native source no longer matches this document revision.' };
  }
  return materializeShow(content, program, record.candidate, span.text);
}

function near(actual: number, expected: number): boolean {
  return Math.abs(actual - expected) <= POSITION_TOLERANCE_PT;
}

function exactShows(program: PageProgram, span: ExistingTextSpan) {
  const text = normalizeExistingTextForMatch(span.text);
  return program.shows.filter((candidate) => text.length > 0 &&
    normalizeExistingTextForMatch(candidate.text) === text &&
    candidate.renderMatrix.every((value, index) => near(value, span.transform[index])));
}

function materializeShow(
  content: ExistingTextContentStreamReadResult,
  program: PageProgram,
  candidate: ExistingTextPageSpaceCandidate,
  decodedText: string,
): { show: IndependentTextShow } | { reason: string } {
  const { operations } = program;
  const { placement, provenance, renderMatrix } = candidate;
  if (!placement || ![0, 1, 2].some((mode) => placement.renderingMode === mode)) {
    return { reason: 'The selected text uses an unsupported font binding or text rendering mode.' };
  }

  // Tm and ET discard the advanced position. Relative line moves first read
  // the prior line matrix, which the move writer can explicitly restore.
  let restoreLineMatrix: boolean | undefined;
  let resumeCursorAdjustment: number | undefined;
  for (let index = placement.operationIndex + 1; index < operations.length; index += 1) {
    const { operator, operands } = operations[index];
    if (operator === 'ET' && operands.length === 0 ||
        operator === 'Tm' && operands.length === 6 && operands.every((operand) => operand.kind === 'number')) {
      restoreLineMatrix = false;
      break;
    }
    if (operator === 'T*' && operands.length === 0 ||
        (operator === 'Td' || operator === 'TD') &&
        operands.length === 2 && operands.every((operand) => operand.kind === 'number') ||
        operator === "'" || operator === '"') {
      restoreLineMatrix = true;
      break;
    }
    if (operator === 'Tj' || operator === 'TJ') {
      resumeCursorAdjustment = cursorAdjustmentAfterShow(placement);
      if (resumeCursorAdjustment !== undefined) restoreLineMatrix = true;
      break;
    }
    if (operator === 'BT') break;
  }
  if (restoreLineMatrix === undefined) {
    return { reason: 'This text shares its position with following text. Changing it independently would move the next text.' };
  }

  const operation = operations[placement.operationIndex];
  const record = physicalNativeTextSource(content, program, candidate);
  if (!record) {
    const start = provenance.operator === "'" || provenance.operator === '"'
      ? operation?.rawStart
      : provenance.operator === 'TJ' ? provenance.arrayRange.start : provenance.operandRange.start;
    const end = provenance.operatorRange.end;
    const crossesStream = start !== undefined && start >= 0 && end > start &&
      program.offsets.slice(1, -1).some(offset => start < offset && offset < end);
    return { reason: crossesStream ? 'The selected text show spans multiple PDF content entries.'
      : 'The selected text show has no verified physical content range.' };
  }
  const { stream, offset } = record;
  const mapRange = (range: { start: number; end: number }) => ({
    start: range.start - offset,
    end: range.end - offset,
  });
  const source = {
    ...provenance,
    streamIndex: stream.streamIndex,
    streamRef: stream.streamRef,
    operatorIndex: record.operatorIndex,
    operatorRange: mapRange(provenance.operatorRange),
    operandRange: mapRange(provenance.operandRange),
    decodedText,
  };
  return {
    show: {
      stream,
      provenance: provenance.operator === 'TJ'
        ? { ...source, operator: 'TJ', arrayRange: mapRange(provenance.arrayRange) }
        : { ...source, operator: provenance.operator },
      operation,
      placement,
      renderMatrix,
      start: record.start,
      end: record.end,
      restoreLineMatrix,
      resumeCursorAdjustment,
    },
  };
}

function cursorAdjustmentAfterShow(placement: ExistingTextShowPlacement): number | undefined {
  const { textLineMatrix: line, textMatrix: text, textSpaceAdvance, horizontalFontSize } = placement;
  if (textSpaceAdvance === null || !Number.isFinite(horizontalFontSize) || horizontalFontSize <= 0 ||
      !text.slice(0, 4).every((value, index) => value === line[index])) return;

  const [a, b] = line;
  const dx = text[4] - line[4];
  const dy = text[5] - line[5];
  const offset = (a * dx + b * dy) / (a * a + b * b);
  if (Math.hypot(dx - offset * a, dy - offset * b) > 1e-6) return;
  const adjustment = -(offset + textSpaceAdvance) * 1000 / horizontalFontSize;
  return Number.isFinite(adjustment) ? adjustment : undefined;
}
