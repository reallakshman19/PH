import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { readExistingTextPageContentStreamsFromDocument } from '@/adapters/pdf-text/PdfLibExistingTextContentStreams';
import type { ExistingTextContentStreamReadResult } from '@/core/existing-text/provenanceTypes';

type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Doc = import('pdf-lib').PDFDocument;
type Parsed = { lib: Lib; document: Doc; pages: Map<number, ExistingTextContentStreamReadResult> };
const documents = new WeakMap<Uint8Array, Promise<Parsed>>();

/** Read-only shared source inventory. Never use the cached document for a
 * mutation. The immutable working-bytes instance owns the cache lifetime. */
export async function readNativePageSource(bytes: Uint8Array, pageIndex: number) {
  let pending = documents.get(bytes);
  if (!pending) {
    pending = pdfLib().then(async lib => ({
      lib, document: await lib.PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false }),
      pages: new Map<number, ExistingTextContentStreamReadResult>(),
    }));
    documents.set(bytes, pending);
    void pending.catch(() => { if (documents.get(bytes) === pending) documents.delete(bytes); });
  }
  const { lib, document, pages } = await pending;
  let content = pages.get(pageIndex);
  if (!content) {
    content = readExistingTextPageContentStreamsFromDocument(document, pageIndex, lib);
    pages.set(pageIndex, content);
  }
  return { lib, document, content };
}
