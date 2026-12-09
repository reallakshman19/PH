import { getExistingTextPageProgram } from './existingTextPageProgram';
import type { ExistingTextPageSpaceCandidate } from './pageSpaceTextWalker';
import type { ExistingTextContentStreamReadResult } from './provenanceTypes';
import type { ExistingTextPageContext, ExistingTextSourceItem } from './types';

type PageProgram = NonNullable<ReturnType<typeof getExistingTextPageProgram>>;

/** Physical owner, not an extracted string or a screen-space match. This first
 * slice covers page content; Form occurrences will carry their invocation path
 * through the same identity when the Form catalog is integrated. */
export interface NativeTextSourceIdentity {
  revisionId: string;
  pageId: string;
  pageIndex: number;
  streamIndex: number;
  streamRef: string | null;
  operatorIndex: number;
  operatorStart: number;
  operatorEnd: number;
}

export interface NativeTextSourceRecord {
  candidate: ExistingTextPageSpaceCandidate;
  stream: ExistingTextContentStreamReadResult['streams'][number];
  offset: number;
  operatorIndex: number;
  operatorStart: number;
  operatorEnd: number;
  start: number;
  end: number;
}

/** Resolve physical ownership once. A show spanning stream entries has no
 * independently writable physical range; it remains a derived display object. */
export function physicalNativeTextSource(
  content: ExistingTextContentStreamReadResult,
  program: PageProgram,
  candidate: ExistingTextPageSpaceCandidate,
): NativeTextSourceRecord | null {
  const placement = candidate.placement;
  if (!placement) return null;
  const operation = program.operations[placement.operationIndex];
  const source = candidate.provenance;
  const start = source.operator === "'" || source.operator === '"'
    ? operation?.rawStart
    : source.operator === 'TJ' ? source.arrayRange.start : source.operandRange.start;
  const end = source.operatorRange.end;
  if (start === undefined || start < 0 || end <= start) return null;
  const index = content.streams.findIndex((_, i) =>
    start >= program.offsets[i] && end <= program.offsets[i + 1]);
  if (index < 0) return null;
  const offset = program.offsets[index];
  return {
    candidate, stream: content.streams[index], offset,
    operatorIndex: placement.operationIndex + 1 -
      program.operations.filter(op => (op.rawEnd ?? 0) <= offset).length,
    operatorStart: source.operatorRange.start - offset,
    operatorEnd: source.operatorRange.end - offset,
    start: start - offset, end: end - offset,
  };
}

function sameOwner(record: NativeTextSourceRecord, source: NativeTextSourceIdentity): boolean {
  return record.stream.streamIndex === source.streamIndex &&
    record.stream.streamRef === source.streamRef &&
    record.operatorIndex === source.operatorIndex &&
    record.operatorStart === source.operatorStart &&
    record.operatorEnd === source.operatorEnd;
}

export function nativeTextSourceKey(source: NativeTextSourceIdentity): string {
  return JSON.stringify([source.revisionId, source.pageId, source.pageIndex,
    source.streamIndex, source.streamRef, source.operatorIndex,
    source.operatorStart, source.operatorEnd]);
}

/** Direct, revision-scoped resolution for an explicitly source-bound selection.
 * Never fall back to matching another equal-looking operator. */
export function findNativeTextSource(
  content: ExistingTextContentStreamReadResult,
  program: PageProgram,
  context: ExistingTextPageContext,
  source: NativeTextSourceIdentity,
): NativeTextSourceRecord | null {
  if (source.revisionId !== context.revisionId || source.pageId !== context.pageId ||
      source.pageIndex !== context.pageIndex || content.pageIndex !== context.pageIndex) return null;
  let result: NativeTextSourceRecord | null = null;
  for (const candidate of program.shows) {
    const record = physicalNativeTextSource(content, program, candidate);
    if (!record || !sameOwner(record, source)) continue;
    if (result) return null;
    result = record;
  }
  return result;
}

/** Native runs for the forthcoming page-selection migration. Every returned
 * item is built from the original program; sourceIndex is only its display
 * ordinal. Unknown advances are omitted rather than invented. */
export function listNativeTextSourceItems(
  content: ExistingTextContentStreamReadResult,
  context: ExistingTextPageContext,
): ExistingTextSourceItem[] {
  if (content.pageIndex !== context.pageIndex) return [];
  const program = getExistingTextPageProgram(content);
  if (!program) return [];
  return program.shows.flatMap((candidate, sourceIndex) => {
    const record = physicalNativeTextSource(content, program, candidate);
    const width = candidate.placement?.advancePt;
    if (!record || typeof width !== 'number' || !Number.isFinite(width) || width <= 0) return [];
    const transform = candidate.renderMatrix;
    return [{
      sourceIndex, text: candidate.text, transform, width,
      height: Math.hypot(transform[2], transform[3]),
      fontName: candidate.provenance.fontResourceName, hasEol: false,
      nativeSource: {
        ...context, streamIndex: record.stream.streamIndex, streamRef: record.stream.streamRef,
        operatorIndex: record.operatorIndex, operatorStart: record.operatorStart,
        operatorEnd: record.operatorEnd,
      },
    }];
  });
}
