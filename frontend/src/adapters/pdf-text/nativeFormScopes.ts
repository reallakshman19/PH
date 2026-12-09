import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { getExistingTextPageProgram, readExistingTextScopedProgram } from '@/core/existing-text/existingTextPageProgram';
import type { ExistingTextContentStreamReadResult, ExistingTextDecodedContentStream } from '@/core/existing-text/provenanceTypes';
import { multiplyTransforms, type PdfContentTransform } from '@/core/pdf-content-stream';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { buildExistingTextResourceDecoders } from './PdfLibExistingTextFontDecoders';

type PDFDict = import('pdf-lib').PDFDict;
type PDFDocument = import('pdf-lib').PDFDocument;
type PDFRawStream = import('pdf-lib').PDFRawStream;
type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Program = NonNullable<ReturnType<typeof getExistingTextPageProgram>>;
export type Clip = { transform: PdfContentTransform; box: readonly number[] };
export type ByteSite = { stream: ExistingTextDecodedContentStream; start: number; end: number };
export interface FormLink {
  parentResources: PDFDict;
  doOperand: ByteSite;
  formName: string;
  form: PDFRawStream;
}
const MAX_DEPTH = 8;
const MAX_INVOCATIONS = 256;
const MAX_DECODED_BYTES = 8 * 1024 * 1024;

export function byteSite(content: ExistingTextContentStreamReadResult, program: Program, start: number, end: number): ByteSite | undefined {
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


export function formInvocationPath(links: readonly FormLink[]) {
  return links.map(({ doOperand, formName }) => ({
    streamIndex: doOperand.stream.streamIndex, streamRef: doOperand.stream.streamRef,
    operandStart: doOperand.start, formName,
  }));
}

export interface FormScope {
  content: ExistingTextContentStreamReadResult;
  program: Program;
  resources: PDFDict;
  links: FormLink[];
  clips: Clip[];
}

/** One traversal for selection and mutation. Existing recursion and decode budgets retained. */
export function visitNativeFormScopes(
  document: PDFDocument, lib: Lib, root: ExistingTextContentStreamReadResult,
  onScope: (scope: FormScope) => void, signal?: AbortSignal,
): { incomplete: boolean } {
  const rootProgram = getExistingTextPageProgram(root);
  if (!rootProgram) return { incomplete: true };
  if (!rootProgram.invocations.length) return { incomplete: false };
  const page = document.getPage(root.pageIndex);
  const resources = page.node.Resources();
  if (!resources) return { incomplete: true };
  const media = page.getMediaBox(), crop = page.getCropBox();
  const pageClip: Clip = { transform: [1,0,0,1,0,0], box: [
    Math.max(media.x,crop.x), Math.max(media.y,crop.y),
    Math.min(media.x+media.width,crop.x+crop.width), Math.min(media.y+media.height,crop.y+crop.height),
  ] };
  const active = new Set<PDFRawStream>();
  const decodedCache = new Map<PDFRawStream, Uint8Array>();
  const resourceDecoders = new WeakMap<PDFDict, ReturnType<typeof buildExistingTextResourceDecoders>>();
  let traversed = 0, scanBudget = MAX_DECODED_BYTES, remainingBytes = MAX_DECODED_BYTES, incomplete = false;

  function visit(content: ExistingTextContentStreamReadResult, program: Program, res: PDFDict, links: FormLink[], clips: Clip[]) {
    const xObjects = res.lookupMaybe(lib.PDFName.of('XObject'), lib.PDFDict);
    if (!xObjects) return;
    for (const { operation, state } of program.invocations) {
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
      onScope({ content: nextContent, program: nextProgram, resources: nextResources, links: path, clips: scopes });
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
  return { incomplete };
}
