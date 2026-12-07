import type { pdfLib } from '@/core/pdf/lazyPdfLib';

type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Doc = import('pdf-lib').PDFDocument;
type PdfArray = import('pdf-lib').PDFArray;

/** Local navigation retains its source point. Remote actions and XYZ zoom
 * factors are left alone. Follow typed destinations structurally, not strings.
 */
export function scaleLocalPdfDestinations(doc: Doc, lib: Lib, scaleByPageRef: ReadonlyMap<string, number>) {
  const visited = new Set<unknown>();
  const scaled = new Set<PdfArray>();
  const visit = (object: unknown) => {
    if (!(object instanceof lib.PDFDict) && !(object instanceof lib.PDFArray)) return;
    if (visited.has(object)) return;
    visited.add(object);
    if (object instanceof lib.PDFArray) {
      // Explicit local destinations use a page reference followed by a
      // destination operator. Coordinates are distinguishable from page labels,
      // ordinary resources, annotations, and GoToR numeric page indices.
      const page = object.size() >= 2 ? object.get(0) : null;
      const op = object.size() >= 2 ? object.get(1) : null;
      if (page instanceof lib.PDFRef && op instanceof lib.PDFName && !scaled.has(object)) {
        const factor = scaleByPageRef.get(page.toString());
        const coordinateIndices = ({
          '/XYZ': [2, 3], '/FitH': [2], '/FitV': [2], '/FitR': [2, 3, 4, 5], '/FitBH': [2], '/FitBV': [2],
        } as Record<string, number[]>)[op.toString()];
        if (factor && coordinateIndices) {
          for (const i of coordinateIndices) {
            if (i >= object.size()) continue;
            const value = object.lookup(i);
            if (value instanceof lib.PDFNumber) object.set(i, lib.PDFNumber.of(value.asNumber() * factor));
          }
          scaled.add(object);
        }
      }
      for (let i = 0; i < object.size(); i++) {
        const child = object.get(i);
        if (!(child instanceof lib.PDFRef)) visit(child);
      }
    } else {
      const action = object.get(lib.PDFName.of('S'));
      const remote = action instanceof lib.PDFName && (action.toString() === '/GoToR' || action.toString() === '/GoToE');
      for (const [key, child] of object.entries()) {
        if (remote && key.toString() === '/D') continue;
        if (!(child instanceof lib.PDFRef)) visit(child);
      }
    }
  };
  for (const [, object] of doc.context.enumerateIndirectObjects()) visit(object);
}
