import { parsePdfContentStreams, type PdfContentOperation } from '@/core/pdf-content-stream';
import { normalizeExistingTextForMatch } from './fontDecoding';
import { walkExistingTextPageSpaceShows, type ExistingTextShowPlacement } from './pageSpaceTextWalker';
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

  // Let the lexer see the same byte sequence the PDF reader executes. Keep
  // the boundaries so a spanning operator can never be rewritten in one entry.
  const offsets = [0];
  for (const stream of content.streams) {
    offsets.push(offsets[offsets.length - 1] + stream.decodedBytes.length);
  }
  const decoded = content.streams.length === 1
    ? content.streams[0].decodedBytes
    : new Uint8Array(offsets[offsets.length - 1]);
  if (content.streams.length > 1) {
    content.streams.forEach((stream, index) => decoded.set(stream.decodedBytes, offsets[index]));
  }
  const ast = parsePdfContentStreams([{ streamIndex: 0, decodedBytes: decoded }]);
  if (!ast.complete) return { reason: 'The selected page has an unsupported text program.' };

  const text = normalizeExistingTextForMatch(span.text);
  const matches = walkExistingTextPageSpaceShows(ast, new Map(), content.fontDecoders, true)
    .filter((candidate) => text.length > 0 && normalizeExistingTextForMatch(candidate.text) === text &&
      candidate.renderMatrix.every((value, index) => Math.abs(value - span.transform[index]) <= 0.05));
  if (matches.length !== 1) {
    return { reason: 'The selected text could not be matched to exactly one PDF text show.' };
  }
  const { placement, provenance } = matches[0];
  if (!placement || ![0, 1, 2].some((mode) => placement.renderingMode === mode)) {
    return { reason: 'The selected text uses an unsupported font binding or text rendering mode.' };
  }

  // Tm and ET discard the advanced position. Relative line moves first read
  // the prior line matrix, which the move writer can explicitly restore.
  let restoreLineMatrix: boolean | undefined;
  let resumeCursorAdjustment: number | undefined;
  for (let index = placement.operationIndex + 1; index < ast.operations.length; index += 1) {
    const { operator, operands } = ast.operations[index];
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
    operatorIndex: placement.operationIndex + 1 - ast.operations.filter((op) => (op.rawEnd ?? 0) <= offset).length,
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
      operation: ast.operations[placement.operationIndex],
      placement,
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
