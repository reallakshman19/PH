import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import type { ResizeFitPlan } from '@/core/pdf-mutation/pageFitGeometry';
import { scaleLocalPdfDestinations } from './pdfFitDestinations';

type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Doc = import('pdf-lib').PDFDocument;

/** PDF-native portion of a fit. Call only inside an owning transaction after
 * computing all plans and preparing version-owned native edits.
 */
export function applyNativeFitPlans(doc: Doc, lib: Lib, plans: readonly ResizeFitPlan[]) {
  const pages = doc.getPages();
  const factors = new Map<string, number>();
  for (const plan of plans) {
    const page = pages[plan.pageIndex];
    if (!page || !Number.isFinite(plan.contentScale) || plan.contentScale <= 0) {
      throw new Error('Invalid page geometry for proportional fit.');
    }
    factors.set(page.ref.toString(), plan.contentScale);
  }
  for (const plan of plans) {
    const page = pages[plan.pageIndex];
    const factor = plan.contentScale;
    if (page.node.Contents()) {
      // Keep the source clip explicit before applying scale. Centering comes
      // from the target box; adding another content translation would drift
      // relative to widgets, native links and PDF destination coordinates.
      page.node.normalize();
      const make = (operators: import('pdf-lib').PDFOperator[]) => doc.context.register(
        lib.PDFContentStream.of(doc.context.obj({}), operators),
      );
      const original = plan.previous;
      page.node.wrapContentStreams(
        make([lib.pushGraphicsState(), lib.concatTransformationMatrix(factor, 0, 0, factor, 0, 0),
          lib.rectangle(original.x, original.y, original.width, original.height), lib.clip(), lib.endPath()]),
        make([lib.popGraphicsState()]),
      );
    }
    if (factor !== 1) page.scaleAnnotations(factor, factor);
    const paper = plan.next;
    for (const name of ['BleedBox', 'TrimBox', 'ArtBox'] as const) {
      const key = lib.PDFName.of(name);
      const existing = page.node.lookupMaybe(key, lib.PDFArray);
      if (!existing || existing.size() !== 4) continue;
      const area = existing.asRectangle();
      const x1 = Math.max(paper.x, area.x * factor);
      const y1 = Math.max(paper.y, area.y * factor);
      const x2 = Math.min(paper.x + paper.width, (area.x + area.width) * factor);
      const y2 = Math.min(paper.y + paper.height, (area.y + area.height) * factor);
      if (x2 > x1 && y2 > y1) page.node.set(key, doc.context.obj([x1, y1, x2, y2]));
      else page.node.delete(key);
    }
    page.setMediaBox(paper.x, paper.y, paper.width, paper.height);
    page.setCropBox(paper.x, paper.y, paper.width, paper.height);
    page.node.delete(lib.PDFName.of('DocPlaneOriginalCropBox'));
  }
  scaleLocalPdfDestinations(doc, lib, factors);
}
