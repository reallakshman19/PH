import type { PdfContentOperation, PdfContentTransform } from '@/core/pdf-content-stream';
import { getExistingTextPageProgram } from './existingTextPageProgram';
import { normalizeExistingTextForMatch } from './fontDecoding';
import type { ExistingTextShowPlacement } from './pageSpaceTextWalker';
import type {
  ExistingTextContentStreamReadResult,
  ExistingTextDecodedContentStream,
  ExistingTextSimpleTextOperator,
} from './provenanceTypes';
import type { ExistingTextSpan } from './types';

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
  const { offsets, operations, shows } = program;

  const text = normalizeExistingTextForMatch(span.text);
  const matches = shows
    .filter((candidate) => text.length > 0 && normalizeExistingTextForMatch(candidate.text) === text &&
      candidate.renderMatrix.every((value, index) => Math.abs(value - span.transform[index]) <= 0.05));
  if (matches.length !== 1) {
    return { reason: 'The selected text could not be matched to exactly one PDF text show.' };
  }
  const { placement, provenance, renderMatrix } = matches[0];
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

  const start = provenance.operator === 'TJ' ? provenance.arrayRange.start : provenance.operandRange.start;
  const end = provenance.operatorRange.end;
  const physicalIndex = content.streams.findIndex((_, index) => start >= offsets[index] && end <= offsets[index + 1]);
  if (physicalIndex < 0) return { reason: 'The selected text show spans multiple PDF content entries.' };

  const offset = offsets[physicalIndex];
  const stream = content.streams[physicalIndex];
  const mapRange = (range: { start: number; end: number }) => ({
    start: range.start - offset,
    end: range.end - offset,
  });
  const source = {
    ...provenance,
    streamIndex: stream.streamIndex,
    streamRef: stream.streamRef,
    operatorIndex: placement.operationIndex + 1 - operations.filter((op) => (op.rawEnd ?? 0) <= offset).length,
    operatorRange: mapRange(provenance.operatorRange),
    operandRange: mapRange(provenance.operandRange),
    decodedText: span.text,
  };
  return {
    show: {
      stream,
      provenance: provenance.operator === 'TJ'
        ? { ...source, operator: 'TJ', arrayRange: mapRange(provenance.arrayRange) }
        : { ...source, operator: 'Tj' },
      operation: operations[placement.operationIndex],
      placement,
      renderMatrix,
      start: start - offset,
      end: end - offset,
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
