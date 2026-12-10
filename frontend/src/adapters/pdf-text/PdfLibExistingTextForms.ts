import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { planNativeBytePatches, sameDecodedBytes, type NativeBytePatch } from '@/core/existing-text/nativeBytePatch';
import { getExistingTextPageProgram } from '@/core/existing-text/existingTextPageProgram';
import { nativeTextSourceKey, nativeTextSpanId, physicalNativeTextSource, type NativeTextSourceRecord } from '@/core/existing-text/nativeTextSourceCatalog';
import { byteSite, formInvocationPath, visitNativeFormScopes, type ByteSite, type Clip, type FormLink, type FormScope } from './nativeFormScopes';
import { decodeExistingTextString, existingTextCodeWidth } from '@/core/existing-text/fontDecoding';
import type { ExistingTextNativeFitDiagnostic } from '@/core/existing-text/fitTypes';
import type {
  ExistingTextContentStreamReadResult, ExistingTextSimpleTextOperator,
} from '@/core/existing-text/provenanceTypes';
import type { ExistingTextSimpleReplacementProof } from '@/core/existing-text/replacementTypes';
import type { ExistingTextEditIntent, ExistingTextSpan } from '@/core/existing-text/types';
import type { PdfContentOperation } from '@/core/pdf-content-stream';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { existingTextFontBox } from './PdfLibExistingTextFont';
import { extractResourceFonts } from './PdfLibFontExtractor';

type PDFDict = import('pdf-lib').PDFDict;
type PDFDocument = import('pdf-lib').PDFDocument;
type PDFName = import('pdf-lib').PDFName;
type PDFRawStream = import('pdf-lib').PDFRawStream;
type PDFRef = import('pdf-lib').PDFRef;
type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Program = NonNullable<ReturnType<typeof getExistingTextPageProgram>>;
type Candidate = Program['shows'][number];
const POSITION_TOLERANCE = 0.05;

function enclose({ transform, box }: Clip, points: readonly (readonly [number, number])[]): boolean {
  const [a,b,c,d,e,f] = transform;
  const det = a*d-b*c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-8 || box[0] >= box[2] || box[1] >= box[3]) return false;
  return points.every(([x,y]) => {
    const dx = x-e, dy = y-f;
    const u = (d*dx-c*dy)/det, v = (a*dy-b*dx)/det;
    return u >= box[0] && u <= box[2] && v >= box[1] && v <= box[3];
  });
}

function makePlan(
  document: PDFDocument, lib: Lib, span: ExistingTextSpan, intent: ExistingTextEditIntent,
  candidate: Candidate, operation: PdfContentOperation, leaf: ByteSite, links: FormLink[],
  resources: PDFDict, content: ExistingTextContentStreamReadResult, clips: Clip[],
) {
  const placement = candidate.placement;
  const decoder = content.fontDecoders?.[candidate.provenance.fontResourceName];
  const metadata = extractResourceFonts(resources, lib).get(candidate.provenance.fontResourceName);
  if (!placement || !metadata || !decoder || intent.replacementText.length > 4096 || placement.formEffectsUnresolved || placement.renderingMode !== 0 ||
      !(placement.horizontalFontSize > 0 && placement.textSpaceFontSize > 0) ||
      placement.textSpaceAdvance == null || placement.textSpaceAdvance <= 0 ||
      intent.styleOverride || !intent.replacementText.trim() || /[\p{Cc}\p{Cf}\p{M}]/u.test(intent.replacementText) ||
      (span.direction !== 'ltr' && span.direction !== undefined)) return;

  const operand = operation.operands[0];
  const glyphString = operation.operator === 'Tj' ? operand :
    operation.operator === 'TJ' && operand?.kind === 'array' && operand.items.length === 1 ? operand.items[0] : undefined;
  if (!glyphString || (glyphString.kind !== 'literal-string' && glyphString.kind !== 'hex-string')) return;
  const observed = decodeExistingTextString(glyphString.bytes, decoder);
  if (!observed || observed.text !== span.text) return;

  // Standard fonts have a fixed outline for each admitted encoded character.
  // A subset only admits the actual glyph codes observed in the original show.
  const sourceCodes = new Map<string, number>();
  const fontBox = existingTextFontBox(metadata, lib);
  if (!fontBox) return;
  const standard = metadata.subtype === 'Type1' && !metadata.descriptor;
  for (const code of standard ? decoder.toUnicode.keys() : observed.codes) {
    const text = decoder.toUnicode.get(code);
    if (text && !sourceCodes.has(text)) sourceCodes.set(text, code);
  }
  const characters = [...sourceCodes.keys()].sort((a,b) => b.length-a.length);
  let advance = 0;
  let first = Infinity, last = -Infinity;
  let hex = '';
  for (let index = 0; index < intent.replacementText.length;) {
    const text = characters.find(key => intent.replacementText.startsWith(key, index));
    if (!text) return;
    const code = sourceCodes.get(text)!;
    const width = existingTextCodeWidth(decoder, code);
    if (width === null || !Number.isFinite(width) || width < 0) return;
    const x = advance / placement.horizontalFontSize;
    first = Math.min(first, x); last = Math.max(last, x);
    const space = decoder.codeBytes === 1 && code === 32 ? placement.wordSpacing : 0;
    advance += width * placement.horizontalFontSize
      + (placement.charSpacing + space) * placement.horizontalFontSize / placement.textSpaceFontSize;
    hex += code.toString(16).padStart(decoder.codeBytes * 2, '0');
    index += text.length;
  }
  if (!Number.isFinite(advance) || advance <= 0 || advance > placement.textSpaceAdvance + 0.01) return;
  const [a,b,c,d,e,f] = candidate.renderMatrix;
  const [left, bottom, right, top] = fontBox;
  const points = [first + left/1000, last + right/1000].flatMap(x =>
    [bottom/1000, top/1000].map(y => [a*x+c*y+e, b*x+d*y+f] as const));
  if (!clips.every(clip => enclose(clip, points))) return;

  const delta = (advance - placement.textSpaceAdvance) * 1000 / placement.horizontalFontSize;
  const token = '<' + hex + '>';
  // Trailing TJ displacement preserves the old cursor without reassigning
  // the text line matrix, spacing, font, rendering mode, or graphics state.
  const payload = Math.abs(delta) < 1e-8
    ? `${token} Tj` : `[${token} ${lib.PDFNumber.of(delta)}] TJ`;
  const provenance: ExistingTextSimpleTextOperator = {
    ...candidate.provenance, streamIndex: leaf.stream.streamIndex, streamRef: leaf.stream.streamRef,
    formPath: formInvocationPath(links),
  };
  const units = Math.hypot(a,b) / placement.horizontalFontSize;
  const fit: Extract<ExistingTextNativeFitDiagnostic, { status: 'fits' }> = {
    schemaVersion: 1, status: 'fits', baseFont: metadata.baseFont, sourceText: span.text, replacementText: intent.replacementText,
    observedAdvancePt: span.advanceWidthPt, fontSizePt: provenance.fontSizePt, tolerancePt: POSITION_TOLERANCE,
    measuredSourceWidthPt: placement.textSpaceAdvance * units, measuredReplacementWidthPt: advance * units,
    observedToMetricScale: 1, projectedReplacementAdvancePt: advance * units, overflowPt: 0,
    layoutAdvisory: 'Edited only the selected occurrence of the shared PDF object.',
  };
  return { document, lib, provenance, metadata, fit, links, leaf, payload, token };
}

type FormTextPlan = NonNullable<ReturnType<typeof makePlan>>;
/** Caller has revalidated canonical row membership in this live scope. */
export function planResolvedFormShow(document: PDFDocument, lib: Lib, scope: FormScope,
  record: NativeTextSourceRecord, span: ExistingTextSpan, intent: ExistingTextEditIntent) {
  const {candidate}=record;
  const operation=candidate.placement && scope.program.operations[candidate.placement.operationIndex];
  if(!operation || operation.rawStart===undefined || operation.rawEnd===undefined ||
    !scope.program.operations.every(op=>op.operator!=='BI'&&op.operator!=='MP'&&op.operator!=='DP')) return;
  const leaf=byteSite(scope.content,scope.program,operation.rawStart,operation.rawEnd);
  if(!leaf) return;
  return makePlan(document,lib,span,intent,candidate,operation,leaf,scope.links,scope.resources,scope.content,scope.clips);
}
/** Physical occurrence writer reused by source-bound glyph operations. */
type FormOccurrenceWritePlan = Pick<FormTextPlan, 'document' | 'lib' | 'leaf' | 'links'> & (
  { payload: string; layout?: never; patches?: never } | { payload?: never; layout?: never; patches: readonly NativeBytePatch[] } | { payload?: never; patches?: never; layout: {
    patches: readonly NativeBytePatch[]; resources: PDFDict; draw: string;
  } }
);
type Resolution = { kind: 'none' } | { kind: 'unsafe'; reason: string } | { kind: 'editable'; plan: FormTextPlan };

export function planExistingFormTextEdit(
  document: PDFDocument, lib: Lib, root: ExistingTextContentStreamReadResult,
  span: ExistingTextSpan, intent: ExistingTextEditIntent, signal?: AbortSignal,
): Resolution {
  const bound = span.nativeSource?.formPath ? span.nativeSource : undefined;
  if (span.nativeSource && !bound) return { kind: 'none' };
  if (bound && (span.nativeRow || bound.revisionId !== span.revisionId || bound.pageId !== span.pageId ||
      bound.pageIndex !== span.pageIndex || root.pageIndex !== span.pageIndex ||
      span.id !== nativeTextSpanId(bound) || intent.sourceRevisionId !== span.revisionId)) {
    return { kind: 'unsafe', reason: 'The selected PDF Form occurrence no longer matches this document revision.' };
  }
  const rootProgram = getExistingTextPageProgram(root);
  if (!rootProgram?.invocations.length) return bound
    ? { kind: 'unsafe', reason: 'The selected PDF Form occurrence is not present.' }
    : { kind: 'none' };
  const matches = (candidate: Candidate) => candidate.text === span.text
    && candidate.renderMatrix.every((value, index) => Math.abs(value - span.transform[index]) <= POSITION_TOLERANCE);
  const directCount = bound ? 0 : rootProgram.shows.filter(matches).length;
  let scopedCount = 0;
  let plan: FormTextPlan | undefined;
  const { incomplete } = visitNativeFormScopes(document, lib, root, ({ content, program, resources, links, clips }) => {
    const path = formInvocationPath(links);
    for (const candidate of program.shows) {
      if (bound) {
        const record = physicalNativeTextSource(content, program, candidate);
        if (!record || nativeTextSourceKey({
          revisionId: span.revisionId, pageId: span.pageId, pageIndex: span.pageIndex,
          streamIndex: record.stream.streamIndex, streamRef: record.stream.streamRef,
          operatorIndex: record.operatorIndex, operatorStart: record.operatorStart, operatorEnd: record.operatorEnd,
          formPath: path,
        }) !== nativeTextSourceKey(bound)) continue;
        if (!matches(candidate)) continue;
      } else if (!matches(candidate)) continue;
      scopedCount++;
      if (scopedCount > 1 || directCount > 0) continue;
      const show = candidate.placement && program.operations[candidate.placement.operationIndex];
      if (show?.rawStart === undefined || show.rawEnd === undefined) continue;
      const leaf = byteSite(content, program, show.rawStart, show.rawEnd);
      if (leaf && program.operations.every(op => op.operator !== 'BI' && op.operator !== 'MP' && op.operator !== 'DP')) {
        plan = makePlan(document, lib, span, intent, candidate, show, leaf, links, resources, content, clips);
      }
    }
  }, signal);
  // A bound physical path never falls back to an equal-looking occurrence.
  if (bound && !scopedCount) return { kind: 'unsafe', reason: 'The selected PDF Form occurrence no longer matches this document revision.' };
  if (!scopedCount && !incomplete) return { kind: 'none' };
  if (plan && scopedCount === 1 && !directCount && (bound || !incomplete)) return { kind: 'editable', plan };
  return { kind: 'unsafe', reason: scopedCount > 1 || directCount > 0
    ? 'This text does not have a unique occurrence in the shared PDF objects.'
    : 'This text could not be rewritten safely inside its shared PDF object. The original is preserved.' };
}

function replaceSite(site: ByteSite, text: string, live: Uint8Array) {
  return planNativeBytePatches(live, site.stream.decodedBytes,
    [{start: site.start, end: site.end, bytes: new TextEncoder().encode(text)}]).bytes;
}

function cloneStream(plan: FormOccurrenceWritePlan, source: PDFRawStream, decoded: Uint8Array) {
  const next = plan.document.context.flateStream(decoded);
  for (const [name, value] of source.dict.entries()) {
    if (!['Length', 'Filter', 'DecodeParms', 'DL'].includes(name.decodeText())) next.dict.set(name, value);
  }
  return next;
}

function isolateAlias(plan: FormOccurrenceWritePlan, resources: PDFDict, ref: PDFRef): { resources: PDFDict; alias: PDFName } {
  const name = plan.lib.PDFName.of;
  const cloned = resources.clone();
  const xObjects = resources.lookup(name('XObject'), plan.lib.PDFDict).clone();
  let i = 1;
  while (xObjects.has(name('PDFHubForm' + i))) i++;
  const alias = name('PDFHubForm' + i);
  xObjects.set(alias, ref);
  cloned.set(name('XObject'), xObjects);
  return { resources: cloned, alias };
}

/** Publish one new contents entry and a private branch of resource bindings.
 * The old page/Form resources and every unselected invocation remain intact. */
export function applyExistingFormTextPlan(
  plan: FormOccurrenceWritePlan, pageIndex: number, signal?: AbortSignal,
): ExistingTextSimpleReplacementProof['contentTopology'] {
  const { document, lib, leaf, links, payload } = plan;
  const name = lib.PDFName.of;
  const page = document.getPage(pageIndex);
  const pageContents = page.node.get(name('Contents'));
  const contents = document.context.lookup(pageContents);
  const entries = contents instanceof lib.PDFArray ? [...contents.asArray()] : [pageContents];
  const rootSite = links[0].doOperand;
  const rawRootEntry = entries[rootSite.stream.streamIndex];
  const source = document.context.lookup(rawRootEntry);
  if (!(source instanceof lib.PDFRawStream) ||
      (rawRootEntry instanceof lib.PDFRef ? rawRootEntry.toString() : null) !== rootSite.stream.streamRef) {
    throw new Error('The PDF text occurrence changed before it could be written.');
  }

  // Revalidate the entire path before allocating or publishing aliases. Each
  // invocation's parent and leaf are the actual decoded current stream.
  if (page.node.Resources() !== links[0].parentResources)
    throw Error('The page resource binding changed before editing.');
  const liveParents = links.map((link, i) => {
    const parent = i === 0 ? source : links[i-1].form;
    const resources = i === 0 ? page.node.Resources() :
      parent.dict.lookupMaybe(name('Resources'), lib.PDFDict) ?? links[i-1].parentResources;
    const xObjects = resources?.lookupMaybe(name('XObject'), lib.PDFDict);
    if (resources !== link.parentResources || document.context.lookup(xObjects?.get(name(link.formName))) !== link.form)
      throw Error('The selected Form resource binding changed before editing.');
    const live = lib.decodePDFRawStream(parent).decode();
    if (!sameDecodedBytes(live, link.doOperand.stream.decodedBytes)) throw Error('The selected Form invocation changed before editing.');
    return live;
  });
  const lastForm = links[links.length-1].form;
  const liveLeaf = lib.decodePDFRawStream(lastForm).decode();
  const rewrittenLeaf = plan.layout
    ? (() => {
        const patched = planNativeBytePatches(liveLeaf, leaf.stream.decodedBytes, plan.layout.patches).bytes;
        const prefix = new TextEncoder().encode('q\n');
        const suffix = new TextEncoder().encode('\nQ\n' + plan.layout.draw + '\n');
        const result = new Uint8Array(prefix.length + patched.length + suffix.length);
        result.set(prefix); result.set(patched, prefix.length); result.set(suffix, prefix.length + patched.length);
        return result;
      })()
    : plan.patches ? planNativeBytePatches(liveLeaf, leaf.stream.decodedBytes, plan.patches).bytes
      : replaceSite(leaf, payload!, liveLeaf);
  const pending: { ref: PDFRef; stream: PDFRawStream }[] = [];
  let rewrittenForm = cloneStream(plan, lastForm, rewrittenLeaf);
  if (plan.layout) rewrittenForm.dict.set(name('Resources'), plan.layout.resources);
  for (let i = links.length - 1; i >= 0; i--) {
    const link = links[i];
    const ref = document.context.nextRef();
    pending.push({ ref, stream: rewrittenForm });
    const copied = isolateAlias(plan, link.parentResources, ref);
    const rewrittenBytes = replaceSite(link.doOperand, copied.alias.toString(), liveParents[i]);
    if (i > 0) {
      rewrittenForm = cloneStream(plan, links[i-1].form, rewrittenBytes);
      rewrittenForm.dict.set(name('Resources'), copied.resources);
    } else {
      const newRootRef = document.context.nextRef();
      const newRoot = cloneStream(plan, source, rewrittenBytes);
      entries[rootSite.stream.streamIndex] = newRootRef;
      const rootContents = contents instanceof lib.PDFArray ? document.context.obj(entries) : newRootRef;
      throwIfAborted(signal, 'write the selected shared PDF occurrence');
      for (const item of pending) document.context.assign(item.ref, item.stream);
      document.context.assign(newRootRef, newRoot);
      page.node.set(name('Resources'), copied.resources);
      page.node.set(name('Contents'), rootContents);
    }
  }
  return contents instanceof lib.PDFArray
    ? (pageContents instanceof lib.PDFRef ? 'array-indirect' : 'array-direct')
    : (pageContents instanceof lib.PDFRef ? 'single-indirect' : 'single-direct');
}
