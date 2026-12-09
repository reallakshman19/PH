import { getExistingTextPageProgram } from './existingTextPageProgram';
import type { ExistingTextPageSpaceCandidate } from './pageSpaceTextWalker';
import type { ExistingTextContentStreamReadResult, ExistingTextSimpleTextOperator } from './provenanceTypes';
import type { ExistingTextPageContext, ExistingTextSourceItem } from './types';

type PageProgram = NonNullable<ReturnType<typeof getExistingTextPageProgram>>;

/** Physical owner, not an extracted string or a screen-space match. */
export interface NativeTextSourceIdentity {
  revisionId: string;
  pageId: string;
  pageIndex: number;
  streamIndex: number;
  streamRef: string | null;
  operatorIndex: number;
  operatorStart: number;
  operatorEnd: number;
  /** Ordered physical Do sites from page contents to the leaf Form. */
  formPath?: NonNullable<ExistingTextSimpleTextOperator['formPath']>;
}

const precedingOperations = new WeakMap<PageProgram, Map<number, number>>();

function countPrecedingOperations(program: PageProgram, offset: number): number {
  let counts = precedingOperations.get(program);
  if (!counts) { counts = new Map(); precedingOperations.set(program, counts); }
  const known = counts.get(offset);
  if (known !== undefined) return known;
  const count = program.operations.filter(op => (op.rawEnd ?? 0) <= offset).length;
  counts.set(offset, count);
  return count;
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
      countPrecedingOperations(program, offset),
    operatorStart: source.operatorRange.start - offset,
    operatorEnd: source.operatorRange.end - offset,
    start: start - offset, end: end - offset,
  };
}

function ownerKey(source: Pick<NativeTextSourceIdentity, 'streamIndex' | 'streamRef' | 'operatorIndex' | 'operatorStart' | 'operatorEnd'>): string {
  return JSON.stringify([source.streamIndex, source.streamRef, source.operatorIndex, source.operatorStart, source.operatorEnd]);
}

const catalogs = new WeakMap<ExistingTextContentStreamReadResult, Map<string, NativeTextSourceRecord | null>>();

function sourceCatalog(content: ExistingTextContentStreamReadResult, program: PageProgram) {
  let catalog = catalogs.get(content);
  if (catalog) return catalog;
  catalog = new Map();
  for (const candidate of program.shows) {
    const record = physicalNativeTextSource(content, program, candidate);
    if (!record) continue;
    const key = ownerKey({ ...record, streamIndex: record.stream.streamIndex, streamRef: record.stream.streamRef });
    catalog.set(key, catalog.has(key) ? null : record);
  }
  catalogs.set(content, catalog);
  return catalog;
}

export function isNativeTextSourceIdentity(value: unknown): value is NativeTextSourceIdentity {
  if (!value || typeof value !== 'object') return false;
  const source = value as Partial<NativeTextSourceIdentity>;
  return typeof source.revisionId === 'string' && !!source.revisionId &&
    typeof source.pageId === 'string' && !!source.pageId &&
    (source.streamRef === null || typeof source.streamRef === 'string') &&
    [source.pageIndex, source.streamIndex, source.operatorIndex, source.operatorStart, source.operatorEnd]
      .every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) &&
    source.operatorIndex! > 0 && source.operatorEnd! > source.operatorStart! &&
    (source.formPath === undefined || (Array.isArray(source.formPath) && source.formPath.length > 0 &&
      source.formPath.every(link => link && Number.isSafeInteger(link.streamIndex) && link.streamIndex >= 0 &&
        (link.streamRef === null || typeof link.streamRef === 'string') &&
        Number.isSafeInteger(link.operandStart) && link.operandStart >= 0 &&
        typeof link.formName === 'string' && link.formName.length > 0)));
}

export function nativeTextSpanId(source: NativeTextSourceIdentity): string {
  return 'existing-text:native:' + nativeTextSourceKey(source);
}

export function nativeTextSourceKey(source: NativeTextSourceIdentity): string {
  return JSON.stringify([source.revisionId, source.pageId, source.pageIndex,
    source.streamIndex, source.streamRef, source.operatorIndex,
    source.operatorStart, source.operatorEnd, ...(source.formPath ? [source.formPath.map(link =>
      [link.streamIndex, link.streamRef, link.operandStart, link.formName])] : [])]);
}

/** Direct, revision-scoped resolution for an explicitly source-bound selection.
 * Never fall back to matching another equal-looking operator. */
export function findNativeTextSource(
  content: ExistingTextContentStreamReadResult,
  program: PageProgram,
  context: ExistingTextPageContext,
  source: NativeTextSourceIdentity,
): NativeTextSourceRecord | null {
  if (source.formPath || source.revisionId !== context.revisionId || source.pageId !== context.pageId ||
      source.pageIndex !== context.pageIndex || content.pageIndex !== context.pageIndex) return null;
  return sourceCatalog(content, program).get(ownerKey(source)) ?? null;
}

/** Native runs for the forthcoming page-selection migration. Every returned
 * item is built from the original program; sourceIndex is only its display
 * ordinal. Unknown advances are omitted rather than invented. */
export function listNativeTextSourceItems(
  content: ExistingTextContentStreamReadResult,
  context: ExistingTextPageContext,
  options?: { includeWhitespace?: boolean },
): ExistingTextSourceItem[] {
  if (content.pageIndex !== context.pageIndex) return [];
  const program = getExistingTextPageProgram(content);
  if (!program) return [];
  return listScopedNativeTextSourceItems(content, program, context, options);
}

/** Use the already interpreted scoped program, including its inherited CTM. */
export function listScopedNativeTextSourceItems(
  content: ExistingTextContentStreamReadResult, program: PageProgram, context: ExistingTextPageContext,
  options?: { includeWhitespace?: boolean; formPath?: NativeTextSourceIdentity['formPath'] },
): ExistingTextSourceItem[] {
  if (content.pageIndex !== context.pageIndex) return [];
  return program.shows.flatMap((candidate, sourceIndex) => {
    const record = physicalNativeTextSource(content, program, candidate);
    const width = candidate.placement?.advancePt;
    if (!record || !(options?.includeWhitespace ? candidate.text.length : candidate.text.trim()) || ![0, 1, 2].includes(candidate.placement?.renderingMode ?? -1) || typeof width !== 'number' || !Number.isFinite(width) || width <= 0) return [];
    const transform = candidate.renderMatrix;
    return [{
      sourceIndex, text: candidate.text, transform, width,
      height: Math.hypot(transform[2], transform[3]),
      fontName: candidate.provenance.fontResourceName, hasEol: false,
      nativeSource: {
        ...context, streamIndex: record.stream.streamIndex, streamRef: record.stream.streamRef,
        operatorIndex: record.operatorIndex, operatorStart: record.operatorStart,
        operatorEnd: record.operatorEnd,
        ...(options?.formPath ? { formPath: options.formPath } : {}),
      },
    }];
  });
}

/** Compare source paint sites lexicographically across nested invocations. */
export function compareNativeTextPaintOrder(a: NativeTextSourceIdentity, b: NativeTextSourceIdentity): number {
  const sites = (s: NativeTextSourceIdentity) => [
    ...(s.formPath ?? []).map(link => [link.streamIndex, link.operandStart]),
    [s.streamIndex, s.operatorStart],
  ];
  const left = sites(a), right = sites(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const delta = left[i][0] - right[i][0] || left[i][1] - right[i][1];
    if (delta) return delta;
  }
  return left.length - right.length;
}
