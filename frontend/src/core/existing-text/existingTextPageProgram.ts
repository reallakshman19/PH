import { parsePdfContentStreams } from '@/core/pdf-content-stream';
import { walkExistingTextPageSpaceShows, type ExistingTextFormInvocation, type ExistingTextFormState } from './pageSpaceTextWalker';
import type { ExistingTextContentStreamReadResult } from './provenanceTypes';

export function readExistingTextScopedProgram(content: ExistingTextContentStreamReadResult, initialState?: ExistingTextFormState, includeGlyphs=false) {
  if (!content.complete || content.streams.length === 0) return null;

  // Retain physical offsets for writes, but follow one lexical sequence for
  // graphics state, text state, and pending paths.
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
  if (!ast.complete) return null;
  const invocations: ExistingTextFormInvocation[] = [];
  const shows = walkExistingTextPageSpaceShows(ast, new Map(), content.fontDecoders, true, {
    initialState, includeGlyphs, onInvoke: invocation => invocations.push(invocation),
  });
  return { operations: ast.operations, offsets, shows, invocations };
}

const programs = new WeakMap<ExistingTextContentStreamReadResult, ReturnType<typeof readExistingTextScopedProgram>>();

export function getExistingTextPageProgram(content: ExistingTextContentStreamReadResult) {
  if (!programs.has(content)) programs.set(content, readExistingTextScopedProgram(content));
  return programs.get(content) ?? null;
}
