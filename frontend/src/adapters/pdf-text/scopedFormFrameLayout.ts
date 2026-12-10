import { invertFormLayoutTransform, formLayoutClipContains } from '@/core/existing-text/scopedFormLayoutGeometry';
import { getExistingTextPageProgram } from '@/core/existing-text/existingTextPageProgram';
import { listScopedNativeTextSourceItems, nativeTextSpanId, nativeTextSourceKey, physicalNativeTextSource } from '@/core/existing-text/nativeTextSourceCatalog';
import type { ExistingTextSpan } from '@/core/existing-text/types';
import type { NativeBytePatch } from '@/core/existing-text/nativeBytePatch';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { readExistingTextPageContentStreamsFromDocument } from './PdfLibExistingTextContentStreams';
import { formInvocationPath, visitNativeFormScopes, type FormScope } from './nativeFormScopes';
import { resolveScopedFormRow } from './scopedFormRows';
import { applyExistingFormTextPlan } from './PdfLibExistingTextForms';

type Doc = import('pdf-lib').PDFDocument;
type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Program = NonNullable<ReturnType<typeof getExistingTextPageProgram>>;
type Candidate = Program['shows'][number];

function pathKey(path: NonNullable<ExistingTextSpan['nativeSource']>['formPath']) {
  return JSON.stringify(path?.map(link => [link.streamIndex, link.streamRef, link.operandStart, link.formName]));
}

/** Resolve explicit physical runs in exactly one invocation. Never match
 * against display strings or a sibling occurrence. */
export function resolveScopedFormFrame(document: Doc, lib: Lib, spans: readonly ExistingTextSpan[], pageIndex: number, signal?: AbortSignal) {
  const sourceSpans = spans.flatMap(span => span.nativeRow
    ? resolveScopedFormRow(document, lib, span, span.revisionId, signal) : [span]);
  const path = sourceSpans[0]?.nativeSource?.formPath;
  if (!path?.length || new Set(sourceSpans.map(span=>span.id)).size !== sourceSpans.length || sourceSpans.some(span => !span.nativeSource
    || pathKey(span.nativeSource.formPath) !== pathKey(path))) {
    throw Error('This frame crosses physical Form occurrences; select text in one Form.');
  }
  const root = readExistingTextPageContentStreamsFromDocument(document, pageIndex, lib, signal);
  const matches: FormScope[] = [];
  visitNativeFormScopes(document, lib, root, scope => {
    if (pathKey(formInvocationPath(scope.links)) === pathKey(path)) matches.push(scope);
  }, signal);
  if (matches.length !== 1) throw Error('The selected Form occurrence changed.');
  const scope = matches[0];
  const context = { revisionId: spans[0].revisionId, pageId: spans[0].pageId, pageIndex };
  const runs = listScopedNativeTextSourceItems(scope.content, scope.program, context, { formPath: path, includeWhitespace: true });
  const candidates = new Map<string, Candidate>();
  for (const candidate of scope.program.shows) {
    const record = physicalNativeTextSource(scope.content, scope.program, candidate);
    if (!record) continue;
    const key = nativeTextSourceKey({ revisionId: spans[0].revisionId, pageId: spans[0].pageId, pageIndex,
      streamIndex: record.stream.streamIndex, streamRef: record.stream.streamRef, operatorIndex: record.operatorIndex,
      operatorStart: record.operatorStart, operatorEnd: record.operatorEnd, formPath: path });
    candidates.set(key, candidate);
  }
  const selected = sourceSpans.map(span => {
    const key = nativeTextSourceKey(span.nativeSource!);
    const run = runs.find(item => nativeTextSourceKey(item.nativeSource!) === key);
    const candidate = candidates.get(key);
    if (!run || !candidate || span.id !== nativeTextSpanId(span.nativeSource!) || run.text !== span.text || run.width !== span.advanceWidthPt
      || !run.transform.every((value, index) => value === span.transform[index])) throw Error('The selected Form text changed.');
    return candidate;
  });
  if (selected.some(candidate => candidate.provenance.fontResourceName !== selected[0].provenance.fontResourceName
    || JSON.stringify(candidate.placement?.fillPaint) !== JSON.stringify(selected[0].placement?.fillPaint)))
    throw Error('The selected Form rows have different paint or font styles.');
  // Local graphics/marked-content effects cannot be silently relocated by
  // an appended layout. Existing native glyph edits remain available.
  let graphics = 0, text = 0;
  for (const op of scope.program.operations) {
    if (op.operator === 'q') graphics++;
    if (op.operator === 'Q' && --graphics < 0) throw Error('Unbalanced Form graphics state.');
    if (op.operator === 'BT') text++;
    if (op.operator === 'ET' && --text < 0) throw Error('Unbalanced Form text state.');
    if (['W', 'W*', 'gs', 'BDC', 'BMC', 'EMC', 'MP', 'DP'].includes(op.operator))
      throw Error('This Form has local clipping or graphics effects requiring a different reflow strategy.');
  }
  if (graphics || text) throw Error('Unbalanced Form content state.');
  const patches: NativeBytePatch[] = selected.map(candidate => {
    const record = physicalNativeTextSource(scope.content, scope.program, candidate)!;
    const p = candidate.placement;
    if (!p || p.formEffectsUnresolved || p.renderingMode !== 0 || !p.fillPaint
      || p.textSpaceAdvance === null || !Number.isFinite(p.textSpaceAdvance) || p.horizontalFontSize <= 0
      || !['Tj', 'TJ'].includes(candidate.provenance.operator))
      throw Error('This Form text requires a different reflow strategy.');
    const advance = lib.PDFNumber.of(-1000 * p.textSpaceAdvance / p.horizontalFontSize);
    const cursor = '[' + advance + '] TJ\n';
    const payload = p.charSpacing === 0 ? cursor : '0 Tc\n' + cursor + lib.setCharacterSpacing(p.charSpacing) + '\n';
    return { start: record.start, end: record.end, bytes: new TextEncoder().encode('\n' + payload) };
  });
  return { scope, selected, patches };
}
export type ScopedFormFrame = ReturnType<typeof resolveScopedFormFrame>;

export function scopedFrameContains(frame: ScopedFormFrame, x: number, y: number): boolean {
  return frame.scope.clips.every(({ transform, box }) => formLayoutClipContains(transform, box, x, y));
}

/** Map page-space layout into the original leaf Form coordinate system.
 * The outer Form /BBox and inherited clipping remain in effect. */
export function writeScopedFormFrame(document: Doc, lib: Lib, frame: ScopedFormFrame, pageIndex: number,
  fontRef: import('pdf-lib').PDFRef, draw: (alias: import('pdf-lib').PDFName) => string, signal?: AbortSignal) {
  const { scope, patches } = frame;
  const inverse = invertFormLayoutTransform(scope.clips[scope.clips.length - 1].transform);
  const resources = scope.resources.clone(document.context);
  const fontKey = lib.PDFName.of('Font');
  const fonts = resources.lookupMaybe(fontKey, lib.PDFDict)?.clone(document.context) ?? document.context.obj({});
  let index = 1;
  while (fonts.has(lib.PDFName.of('PDFHubLayout' + index))) index++;
  const alias = lib.PDFName.of('PDFHubLayout' + index);
  fonts.set(alias, fontRef);
  resources.set(fontKey, fonts);
  const stream = scope.content.streams[0];
  applyExistingFormTextPlan({document, lib, links: scope.links,
    leaf: {stream, start: 0, end: stream.decodedBytes.length},
    layout: {patches, resources, draw: 'q\n' + inverse.map(n => lib.PDFNumber.of(n)).join(' ') + ' cm\n' + draw(alias) + '\nQ'},
  }, pageIndex, signal);
}
