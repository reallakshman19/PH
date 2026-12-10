type PDFDocument = import('pdf-lib').PDFDocument;
type PDFFont = import('pdf-lib').PDFFont;

/**
 * A subset embedder is mutable only until the first PDF serialization.
 * pdf-lib 1.17.x indexes glyphs by subset CID; encoding a composite outline
 * can introduce additional component CIDs during embedding. Growing the same
 * embedder after that point can leave holes in its widths/ToUnicode tables.
 * Never modify an already published font dictionary. Keep coalescing callers
 * within the same unpublished resource; the existing native donor resolver
 * remains responsible for reuse of already embedded, verified glyphs.
 */
export async function getMutableSubsetResource<T>(
  doc: PDFDocument,
  cache: Map<string, Promise<T>>,
  key: string,
  create: () => Promise<T>,
  fontOf: (resource: T) => PDFFont,
): Promise<T> {
  for (;;) {
    const pending = cache.get(key);
    if (pending) {
      const resource = await pending;
      if (cache.get(key) !== pending) continue;
      if (doc.context.lookup(fontOf(resource).ref) === undefined) return resource;
    }
    const next = Promise.resolve().then(create);
    cache.set(key, next);
    try {
      return await next;
    } catch (error) {
      if (cache.get(key) === next) cache.delete(key);
      throw error;
    }
  }
}
