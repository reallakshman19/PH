import { getExistingTextPageProgram } from './existingTextPageProgram';
import { findNativeTextSource, isNativeTextSourceIdentity, listScopedNativeTextSourceItems, nativeTextSourceKey, physicalNativeTextSource,
  type NativeTextSourceIdentity } from './nativeTextSourceCatalog';
import type { ExistingTextContentStreamReadResult } from './provenanceTypes';
import type { ExistingTextPageContext, ExistingTextSourceItem, ExistingTextFragmentRange } from './types';

export interface NativeTextRowMember {
  source: NativeTextSourceIdentity;
  /** UTF-16 logical offsets. A gap between members is inferred whitespace,
   * never a source glyph. Whitespace-only shows retain their physical owner. */
  range: ExistingTextFragmentRange;
}

export function nativeTextRowId(members: readonly NativeTextRowMember[]): string {
  return 'existing-text:row:' + JSON.stringify(members.map(({ source, range }) =>
    [nativeTextSourceKey(source), range.start, range.end]));
}

export function isNativeTextRow(value: unknown): value is readonly NativeTextRowMember[] {
  if (!Array.isArray(value) || value.length < 2) return false;
  let end = 0;
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || !isNativeTextSourceIdentity(item.source) || !item.range ||
        !Number.isSafeInteger(item.range.start) || !Number.isSafeInteger(item.range.end) ||
        item.range.start < end || item.range.end <= item.range.start) return false;
    const key = nativeTextSourceKey(item.source);
    if (seen.has(key)) return false;
    seen.add(key);
    end = item.range.end;
  }
  return true;
}

/** Layout grouping, not inverse text matching. It operates only on consecutive
 * physical source shows, and never changes their identities. Same baseline
 * and direction are required, but font size and font resource may differ.
 * The spacing policy is the existing row layout convention: up to half an em
 * joins, a gap of at least one fifth em is represented as inferred space.
 * Kerning can overlap the prior advance, but must progress beyond its last
 * actual glyph origin. Coincident shows are separate selectable rows. */
export function buildScopedNativeTextRowItems(
  content: ExistingTextContentStreamReadResult, context: ExistingTextPageContext,
  program: NonNullable<ReturnType<typeof getExistingTextPageProgram>>,
  formPath?: NativeTextSourceIdentity['formPath'],
): ExistingTextSourceItem[] {
  const runs = listScopedNativeTextSourceItems(content, program, context, { includeWhitespace: true, formPath });
  const scopedRecords = formPath ? new Map(program.shows.flatMap(candidate => {
    const record = physicalNativeTextSource(content, program, candidate);
    return record ? [[nativeTextSourceKey({ ...context, streamIndex:record.stream.streamIndex,
      streamRef:record.stream.streamRef, operatorIndex:record.operatorIndex,
      operatorStart:record.operatorStart,operatorEnd:record.operatorEnd,formPath }),record] as const] : [];
  })) : null;
  const recordFor = (source: NativeTextSourceIdentity) => scopedRecords
    ? scopedRecords.get(nativeTextSourceKey(source))
    : findNativeTextSource(content, program, context, source);
  const result: ExistingTextSourceItem[] = [];
  let members: ExistingTextSourceItem[] = [];
  let rowText = '';
  let rowMembers: NativeTextRowMember[] = [];
  const flush = () => {
    if (members.length && rowText.trim()) {
      const first = members[0];
      if (members.length === 1) result.push(first);
      else {
        const [a, b, , , x, y] = first.transform;
        const sx = Math.hypot(a, b);
        const width = Math.max(...members.map(item =>
          ((item.transform[4] - x) * a + (item.transform[5] - y) * b) / sx + item.width));
        result.push({ ...first, text: rowText, width,
          height: Math.max(...members.map(item => item.height)), nativeRow: rowMembers });
      }
    }
    members = []; rowText = ''; rowMembers = [];
  };
  for (const run of runs) {
    const prior = members.at(-1);
    let separator = '';
    if (prior) {
      const first = members[0];
      const [a, b, , , x, y] = first.transform;
      const [pa, pb, , , px, py] = prior.transform;
      const [ra, rb, , , rx, ry] = run.transform;
      const sx = Math.hypot(a, b), ps = Math.hypot(pa, pb), rs = Math.hypot(ra, rb);
      const across = ((rx - x) * -b + (ry - y) * a) / sx;
      const progress = ((rx - px) * a + (ry - py) * b) / sx;
      const gap = progress - prior.width;
      const previous = recordFor(prior.nativeSource!);
      const current = recordFor(run.nativeSource!);
      const lastGlyph = previous?.candidate.placement?.glyphOriginsPt?.[1];
      const before = previous?.candidate.placement?.operationIndex;
      const after = current?.candidate.placement?.operationIndex;
      const intervening = before === undefined || after === undefined || after <= before ||
        program.operations.slice(before + 1, after).some(op => op.operator === 'Do' ||
          op.operator === 'Tj' || op.operator === "'" || op.operator === '"' ||
          (op.operator === 'TJ' && !(op.operands.length === 1 && op.operands[0].kind === 'array' &&
            op.operands[0].items.every(item => item.kind === 'number'))));
      const joins = run.sourceIndex === prior.sourceIndex + 1 && !intervening &&
        sx > 0 && ps > 0 && rs > 0 &&
        Math.abs(ra / rs - a / sx) <= 1e-6 && Math.abs(rb / rs - b / sx) <= 1e-6 &&
        Math.abs(across) <= 0.05 && progress > 0 &&
        (gap >= 0 || (lastGlyph !== undefined && progress > lastGlyph)) &&
        gap <= Math.min(ps, rs) / 2;
      if (!joins) flush();
      else if (gap >= Math.min(ps, rs) / 5 && !/\s$/u.test(rowText) && !/^\s/u.test(run.text)) separator = ' ';
    }
    const start = rowText.length + separator.length;
    rowText += separator + run.text;
    rowMembers.push({ source: run.nativeSource!, range: { start, end: rowText.length } });
    members.push(run);
  }
  flush();
  return result;
}

const rowCatalogs = new WeakMap<ExistingTextContentStreamReadResult, Map<string, ExistingTextSourceItem[]>>();
export function listNativeTextRowItems(content: ExistingTextContentStreamReadResult, context: ExistingTextPageContext) {
  let catalog = rowCatalogs.get(content);
  if (!catalog) { catalog = new Map(); rowCatalogs.set(content, catalog); }
  const key = JSON.stringify([context.revisionId, context.pageId, context.pageIndex]);
  let rows = catalog.get(key);
  if (!rows) {
    const program = getExistingTextPageProgram(content);
    rows = program ? buildScopedNativeTextRowItems(content, context, program) : [];
    catalog.set(key, rows);
  }
  return rows;
}
