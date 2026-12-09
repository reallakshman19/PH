import { readNativePageSource } from '../pdf-text/nativePageSourceCache';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { readExistingTextPageContentStreamsFromDocument } from '../pdf-text/PdfLibExistingTextContentStreams';
import { installNativePageContentPatch } from '../pdf-text/PdfLibExistingTextReplacement';
import { listNativePageFills, resolveNativePageFill, nativePageFillPatch, type NativePageFill, type NativePageFillEdit } from '@/core/pdf-content-stream/nativePageFills';
import type { ExistingTextPageContext } from '@/core/existing-text/types';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';

type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Doc = import('pdf-lib').PDFDocument;
function pageBounds(doc: Doc, index: number) {
  const page = doc.getPage(index), media = page.getMediaBox(), crop = page.getCropBox();
  return { left: Math.max(media.x, crop.x), bottom: Math.max(media.y, crop.y),
    right: Math.min(media.x + media.width, crop.x + crop.width),
    top: Math.min(media.y + media.height, crop.y + crop.height) };
}

export function readNativePageFillsFromDocument(document: Doc, lib: Lib, context: ExistingTextPageContext) {
  return listNativePageFills(readExistingTextPageContentStreamsFromDocument(document, context.pageIndex, lib),
    context, pageBounds(document, context.pageIndex));
}

export async function readNativePageFills(bytes: Uint8Array, context: ExistingTextPageContext) {
  const { document, content } = await readNativePageSource(bytes, context.pageIndex);
  return listNativePageFills(content, context, pageBounds(document, context.pageIndex));
}

export function applyNativePageFillEdit(document: Doc, lib: Lib, context: ExistingTextPageContext,
  selected: NativePageFill, edit: NativePageFillEdit, signal?: AbortSignal) {
  throwIfAborted(signal, 'edit native page fill');
  const content = readExistingTextPageContentStreamsFromDocument(document, context.pageIndex, lib, signal);
  const fill = resolveNativePageFill(content, context, pageBounds(document, context.pageIndex), selected);
  const stream = content.streams.find(s => s.streamIndex === fill.streamIndex && s.streamRef === fill.streamRef);
  if (!stream) throw Error('The selected native page stream no longer exists.');
  const bytes = nativePageFillPatch(fill, stream.decodedBytes, edit, n => lib.PDFNumber.of(n).toString());
  installNativePageContentPatch(document, lib, { pageIndex: context.pageIndex, streamIndex: fill.streamIndex,
    streamRef: fill.streamRef, decoded: stream.decodedBytes, start: fill.start, end: fill.end, bytes, signal });
}

export async function editNativePageFill(bytes: Uint8Array, context: ExistingTextPageContext,
  selected: NativePageFill, edit: NativePageFillEdit, signal?: AbortSignal) {
  const lib = await pdfLib();
  const document = await lib.PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  applyNativePageFillEdit(document, lib, context, selected, edit, signal);
  throwIfAborted(signal, 'save native page fill');
  return document.save();
}
