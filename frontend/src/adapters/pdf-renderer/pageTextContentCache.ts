import type { PDFPageProxy } from 'pdfjs-dist';
import { readNativePageTextContent } from '@/core/document-source/nativePageTextContent';
type Items = Awaited<ReturnType<PDFPageProxy['getTextContent']>>['items'];

/** Compatibility projection; native text acquisition and retention now have
 * one owner shared with OCR and engineering consumers. */
export async function readPageTextItems(
  page: PDFPageProxy, signal: AbortSignal | undefined, operation: string,
): Promise<readonly Items[number][]> {
  return (await readNativePageTextContent(page, 'normalized', () => page.getTextContent(), signal, operation)).items;
}
