import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import {
  getExistingTextPageProgram,
  readExistingTextScopedProgram,
} from '@/core/existing-text/existingTextPageProgram';
import { decodeExistingTextString, existingTextCodeWidth } from '@/core/existing-text/fontDecoding';
import type { ExistingTextNativeFitDiagnostic } from '@/core/existing-text/fitTypes';
import type {
  ExistingTextContentStreamReadResult, ExistingTextDecodedContentStream, ExistingTextSimpleTextOperator,
} from '@/core/existing-text/provenanceTypes';
import type { ExistingTextSimpleReplacementProof } from '@/core/existing-text/replacementTypes';
import type { ExistingTextEditIntent, ExistingTextSpan } from '@/core/existing-text/types';
import { multiplyTransforms, type PdfContentOperation, type PdfContentTransform } from '@/core/pdf-content-stream';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { buildExistingTextResourceDecoders } from './PdfLibExistingTextFontDecoders';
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
type Clip = { transform: PdfContentTransform; box: readonly number[] };
type ByteSite = { stream: ExistingTextDecodedContentStream; start: number; end: number };
interface FormLink {
  parentResources: PDFDict;
  /** The occurrence's operand, not the shared Form dictionary's name binding. */
  doOperand: ByteSite;
  formName: string;
  form: PDFRawStream;
}
const MAX_DEPTH = 8;
const MAX_INVOCATIONS = 256;
const MAX_DECODED_BYTES = 8 * 1024 * 1024;
const POSITION_TOLERANCE = 0.05;

function byteSite(content: ExistingTextContentStreamReadResult, program: Program, start: number, end: number): ByteSite | undefined {
  if (!Number.isInteger(start) || end <= start) return;
  const index = content.streams.findIndex((_, i) => start >= program.offsets[i] && end <= program.offsets[i + 1]);
  if (index < 0) return;
  return { stream: content.streams[index], start: start - program.offsets[index], end: end - program.offsets[index] };
}

function nameOperand(site: ByteSite): boolean {
  // The lexer already identifies the operand. Confirm its physical bytes so
  // copying a stream cannot replace a different token or part of an operand.
  const bytes = site.stream.decodedBytes.subarray(site.start, site.end);
  return bytes[0] === 0x2f && bytes.length > 1;
}

function pdfNumbers(dict: PDFDict, name: string, length: number, lib: Lib): number[] | undefined {
  const array = dict.lookupMaybe(lib.PDFName.of(name), lib.PDFArray);
  if (!array || array.size() !== length) return;
  const numbers = array.asArray().map((_, index) => array.lookupMaybe(index, lib.PDFNumber)?.asNumber());
  return numbers.every((n): n is number => typeof n === 'number' && Number.isFinite(n)) ? numbers : undefined;
}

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
    formPath: links.map(({ doOperand, formName }) => ({
      streamIndex: doOperand.stream.streamIndex, streamRef: doOperand.stream.streamRef,
      operandStart: doOperand.start, formName,
    })),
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
type Resolution = { kind: 'none' } | { kind: 'unsafe'; reason: string } | { kind: 'editable'; plan: FormTextPlan };

export function planExistingFormTextEdit(
  document: PDFDocument, lib: Lib, root: ExistingTextContentStreamReadResult,
  span: ExistingTextSpan, intent: ExistingTextEditIntent, signal?: AbortSignal,
): Resolution {
  // An explicitly selected page-stream show is not an inferred Form occurrence.
  if (span.nativeSource) return { kind: 'none' };
  const rootProgram = getExistingTextPageProgram(root);
  if (!rootProgram?.invocations.length) return { kind: 'none' };
  const page = document.getPage(root.pageIndex);
  const resources = page.node.Resources();
  if (!resources) return { kind: 'none' };
  const media = page.getMediaBox(), crop = page.getCropBox();
  const pageClip: Clip = { transform: [1,0,0,1,0,0], box: [
    Math.max(media.x,crop.x), Math.max(media.y,crop.y),
    Math.min(media.x+media.width,crop.x+crop.width), Math.min(media.y+media.height,crop.y+crop.height),
  ] };
  const matches = (candidate: Candidate) => candidate.text === span.text
    && candidate.renderMatrix.every((value, index) => Math.abs(value - span.transform[index]) <= POSITION_TOLERANCE);
  const directCount = rootProgram.shows.filter(matches).length;
  const active = new Set<PDFRawStream>();
  const decodedCache = new Map<PDFRawStream, Uint8Array>();
  const resourceDecoders = new WeakMap<PDFDict, ReturnType<typeof buildExistingTextResourceDecoders>>();
  let traversed = 0, scanBudget = MAX_DECODED_BYTES, remainingBytes = MAX_DECODED_BYTES, scopedCount = 0, incomplete = false;
  let plan: FormTextPlan | undefined;

  function visit(content: ExistingTextContentStreamReadResult, program: Program, res: PDFDict, links: FormLink[], clips: Clip[]) {
    const xObjects = res.lookupMaybe(lib.PDFName.of('XObject'), lib.PDFDict);
    if (!xObjects) return;
    for (const { operation, state } of program.invocations) {
      if (scopedCount > 1) return;
      throwIfAborted(signal, 'resolve shared PDF text');
      const name = operation.operands[0];
      if (operation.operands.length !== 1 || name?.kind !== 'name') continue;
      const key = lib.PDFName.of(name.name.replace(/^\//, ''));
      const ref = xObjects.get(key);
      const stream = document.context.lookup(ref);
      if (!(stream instanceof lib.PDFRawStream) || stream.dict.lookup(lib.PDFName.of('Subtype')) !== lib.PDFName.of('Form')) continue;
      if (++traversed > MAX_INVOCATIONS) { incomplete = true; return; }
      if (links.length >= MAX_DEPTH || active.has(stream) || !state.ctmKnown) { incomplete = true; continue; }
      const from = name.rawStart, to = name.rawEnd;
      const operandSite = from === undefined || to === undefined ? undefined : byteSite(content, program, from, to);
      const matrix = stream.dict.has(lib.PDFName.of('Matrix')) ? pdfNumbers(stream.dict, 'Matrix', 6, lib) : [1,0,0,1,0,0];
      const bbox = pdfNumbers(stream.dict, 'BBox', 4, lib);
      if (!operandSite || !nameOperand(operandSite) || !matrix || !bbox || stream.dict.has(lib.PDFName.of('F'))) {
        incomplete = true; continue;
      }
      let decoded = decodedCache.get(stream);
      if (!decoded) {
        if (stream.getContentsSize() > remainingBytes) { incomplete = true; continue; }
        try {
          const decodedRaw = lib.decodePDFRawStream(stream).getBytes(remainingBytes + 1);
          decoded = decodedRaw instanceof Uint8Array ? decodedRaw : Uint8Array.from(decodedRaw);
        } catch { incomplete = true; continue; }
        if (decoded.length > remainingBytes) { incomplete = true; continue; }
        remainingBytes -= decoded.length;
        decodedCache.set(stream, decoded);
      }
      scanBudget -= decoded.length;
      if (scanBudget < 0) { incomplete = true; return; }
      const nextResources = stream.dict.lookupMaybe(lib.PDFName.of('Resources'), lib.PDFDict) ?? res;
      let fontDecoders = resourceDecoders.get(nextResources);
      if (!fontDecoders) {
        fontDecoders = buildExistingTextResourceDecoders(nextResources, lib);
        resourceDecoders.set(nextResources, fontDecoders);
      }
      const nextContent: ExistingTextContentStreamReadResult = {
        pageIndex: root.pageIndex, complete: true, diagnostics: [],
        streams: [{ streamIndex: 0, streamRef: ref instanceof lib.PDFRef ? ref.toString() : null, decodedBytes: decoded }],
        fontDecoders,
      };
      const ctm = multiplyTransforms(matrix as PdfContentTransform, state.ctm);
      const nextProgram = readExistingTextScopedProgram(nextContent, {
        ...state, ctm, formEffectsUnresolved: state.formEffectsUnresolved ||
          ['OC', 'StructParent', 'StructParents'].some(entry => stream.dict.has(lib.PDFName.of(entry))),
      });
      if (!nextProgram) { incomplete = true; continue; }
      const path = [...links, { parentResources: res, doOperand: operandSite, formName: key.decodeText(), form: stream }];
      const scopes = [...clips, { transform: ctm, box: bbox }];
      for (const candidate of nextProgram.shows.filter(matches)) {
        scopedCount += 1;
        if (scopedCount > 1 || directCount > 0) return;
        const show = candidate.placement && nextProgram.operations[candidate.placement.operationIndex];
        if (show?.rawStart === undefined || show.rawEnd === undefined) continue;
        const leaf = byteSite(nextContent, nextProgram, show.rawStart, show.rawEnd);
        if (leaf && nextProgram.operations.every(op => op.operator !== 'BI' && op.operator !== 'MP' && op.operator !== 'DP')) {
          plan = makePlan(document, lib, span, intent, candidate, show, leaf, path, nextResources, nextContent, scopes);
        }
      }
      active.add(stream);
      visit(nextContent, nextProgram, nextResources, path, scopes);
      active.delete(stream);
    }
  }
  try { visit(root, rootProgram, resources, [], [pageClip]); }
  catch (error) {
    throwIfAborted(signal, 'resolve shared PDF text');
    if (!(error instanceof Error)) throw error;
    incomplete = true;
  }
  if (!scopedCount && !incomplete) return { kind: 'none' };
  if (plan && scopedCount === 1 && !directCount && !incomplete) return { kind: 'editable', plan };
  return { kind: 'unsafe', reason: scopedCount > 1 || directCount > 0
    ? 'This text does not have a unique occurrence in the shared PDF objects.'
    : 'This text could not be rewritten safely inside its shared PDF object. The original is preserved.' };
}

function replaceSite(site: ByteSite, text: string) {
  const replacement = new TextEncoder().encode(text);
  const original = site.stream.decodedBytes;
  const output = new Uint8Array(original.length + replacement.length - (site.end - site.start));
  output.set(original.subarray(0, site.start), 0);
  output.set(replacement, site.start);
  output.set(original.subarray(site.end), site.start + replacement.length);
  return output;
}

function cloneStream(plan: FormTextPlan, source: PDFRawStream, decoded: Uint8Array) {
  const next = plan.document.context.flateStream(decoded);
  for (const [name, value] of source.dict.entries()) {
    if (!['Length', 'Filter', 'DecodeParms'].includes(name.decodeText())) next.dict.set(name, value);
  }
  return next;
}

function isolateAlias(plan: FormTextPlan, resources: PDFDict, ref: PDFRef): { resources: PDFDict; alias: PDFName } {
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
  plan: FormTextPlan, pageIndex: number, signal?: AbortSignal,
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

  const pending: { ref: PDFRef; stream: PDFRawStream }[] = [];
  let rewrittenForm = cloneStream(plan, links[links.length - 1].form, replaceSite(leaf, payload));
  for (let i = links.length - 1; i >= 0; i--) {
    const link = links[i];
    const ref = document.context.nextRef();
    pending.push({ ref, stream: rewrittenForm });
    const copied = isolateAlias(plan, link.parentResources, ref);
    const rewrittenBytes = replaceSite(link.doOperand, copied.alias.toString());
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
