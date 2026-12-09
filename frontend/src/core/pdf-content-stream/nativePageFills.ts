import { getExistingTextPageProgram } from '@/core/existing-text/existingTextPageProgram';
import { collectNativeRectPaint, type NativeRectPaintOccurrence, type PageRect } from '@/core/existing-text/nativeTextClearance';
import type { ExistingTextContentStreamReadResult } from '@/core/existing-text/provenanceTypes';
import type { ExistingTextPageContext } from '@/core/existing-text/types';

export interface NativePageFill extends NativeRectPaintOccurrence, ExistingTextPageContext {
  id: string;
  streamIndex: number;
  streamRef: string | null;
  start: number;
  end: number;
}

export type NativePageFillEdit =
  | { kind: 'remove' }
  | { kind: 'recolor'; color: string }
  | { kind: 'move'; dx: number; dy: number };

export function nativePageFillId(fill: Omit<NativePageFill, 'id'>) {
  return JSON.stringify([fill.revisionId, fill.pageId, fill.pageIndex, fill.streamIndex, fill.streamRef,
    fill.start, fill.end, fill.paintIndex]);
}

export function nativeFillHex(rgb: readonly [number, number, number]): string {
  return '#' + rgb.map(n => Math.round(n * 255).toString(16).padStart(2, '0')).join('');
}

/** Physical fill catalog, not inferred PDF annotations. Uses the existing
 * raw paint interpreter and text program for graphics state and offsets. */
export function listNativePageFills(content: ExistingTextContentStreamReadResult,
  context: ExistingTextPageContext, pageBox: PageRect): NativePageFill[] {
  if (content.pageIndex !== context.pageIndex) return [];
  const program = getExistingTextPageProgram(content);
  if (!program) return [];
  return collectNativeRectPaint(content, pageBox).flatMap(paint => {
    const start = program.operations[paint.pathStartIndex]?.rawStart;
    const end = program.operations[paint.paintIndex]?.rawEnd;
    if (start === undefined || end === undefined || end <= start) return [];
    const index = content.streams.findIndex((_, i) => start >= program.offsets[i] && end <= program.offsets[i + 1]);
    if (index < 0) return [];
    const stream = content.streams[index];
    const source = { ...context, ...paint, streamIndex: stream.streamIndex, streamRef: stream.streamRef,
      start: start - program.offsets[index], end: end - program.offsets[index] };
    return [{ ...source, id: nativePageFillId(source) }];
  });
}

export function resolveNativePageFill(content: ExistingTextContentStreamReadResult,
  context: ExistingTextPageContext, pageBox: PageRect, selected: NativePageFill): NativePageFill {
  if (selected.id !== nativePageFillId(selected)) throw Error('The native page object identity changed.');
  const match = listNativePageFills(content, context, pageBox).find(fill => fill.id === selected.id);
  if (!match || JSON.stringify(match.bounds) !== JSON.stringify(selected.bounds) ||
      JSON.stringify(match.fillRgb) !== JSON.stringify(selected.fillRgb) ||
      JSON.stringify(match.matrix) !== JSON.stringify(selected.matrix)) {
    throw Error('The selected native page object no longer matches its source.');
  }
  return match;
}

/** Isolate changes around the original complete path. Removing paint with n
 * preserves path consumption. Recolor and translation do not change the
 * inherited state of the next path. The source clip remains in force. */
export function nativePageFillPatch(fill: NativePageFill, original: Uint8Array, edit: NativePageFillEdit,
  pdfNumber: (n: number) => string): Uint8Array {
  const bytes = original.subarray(fill.start, fill.end);
  // The parser has already identified one contiguous fill-only path.
  // Copy opaque source bytes verbatim; no UTF-8 re-encoding of PDF comments.
  let prefix: string;
  if (edit.kind === 'remove') {
    const result = bytes.slice();
    const last = result.length - 1;
    if (result[last] === 42) {
      if (result[last - 1] !== 102) throw Error('Invalid fill operator.');
      result[last - 1] = 110;
      result[last] = 32;
    } else {
      if (![70, 102].includes(result[last])) throw Error('Invalid fill operator.');
      result[last] = 110;
    }
    return result;
  }
  if (edit.kind === 'recolor') {
    if (!/^#[0-9a-f]{6}$/i.test(edit.color)) throw Error('Choose a solid RGB color.');
    const rgb = [1, 3, 5].map(i => Number.parseInt(edit.color.slice(i, i + 2), 16) / 255);
    prefix = '\nq\n' + rgb.map(pdfNumber).join(' ') + ' rg\n';
  } else {
    const [a,b,c,d] = fill.matrix;
    const det = a*d-b*c;
    const x = (d*edit.dx-c*edit.dy)/det, y = (a*edit.dy-b*edit.dx)/det;
    if (![x,y].every(Number.isFinite) || det === 0) throw Error('Invalid source translation.');
    prefix = '\nq\n1 0 0 1 ' + pdfNumber(x) + ' ' + pdfNumber(y) + ' cm\n';
  }
  const encoder = new TextEncoder(), head = encoder.encode(prefix), tail = encoder.encode('\nQ\n');
  const result = new Uint8Array(head.length + bytes.length + tail.length);
  result.set(head); result.set(bytes, head.length); result.set(tail, head.length + bytes.length);
  return result;
}
