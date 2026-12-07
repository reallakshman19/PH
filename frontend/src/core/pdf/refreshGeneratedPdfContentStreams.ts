type PdfLibNs = typeof import('pdf-lib');
type ContentStream = import('pdf-lib').PDFContentStream;
const preparedUnencodedSizes = new WeakMap<ContentStream, number>();

/**
 * pdf-lib keeps generated page operators and their compressed bytes separately.
 * In the pinned version, appending operators does not invalidate the compressed
 * cache. Parsed source streams are raw and must not be changed. Only refresh
 * generated operator streams whose appended content changed across checkpoints.
 */
export function refreshGeneratedPdfContentStreams(document: import('pdf-lib').PDFDocument, lib: PdfLibNs): void {
  for (const [, stream] of document.context.enumerateIndirectObjects()) {
    if (!(stream instanceof lib.PDFContentStream)) continue;
    const size = stream.getUnencodedContentsSize();
    if (preparedUnencodedSizes.get(stream) === size) continue;
    const cache = (stream as unknown as { contentsCache?: { invalidate(): void } }).contentsCache;
    if (typeof cache?.invalidate !== 'function') {
      throw new Error('The PDF engine cannot refresh generated content for a retained checkpoint.');
    }
    cache.invalidate();
    preparedUnencodedSizes.set(stream, size);
  }
}
