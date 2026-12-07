import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';
import { PRESET_DIMENSIONS, type NormalizeOptions } from './pdfNormalization';
import { planResizeFit } from './pageFitGeometry';
import { applyNativeFitPlans } from '@/adapters/pdf-mutation/pdfLibFitPages';
import { planResizeAtOriginalScale, type ResizeAtOriginalScalePlan, type ResizeBox } from './pageResizeGeometry';

export type NativeResizeOptions = NormalizeOptions;
type Lib = Awaited<ReturnType<typeof pdfLib>>;
type PdfPage = import('pdf-lib').PDFPage;

function visible(page: PdfPage): ResizeBox {
  const paper = page.getMediaBox();
  const crop = page.getCropBox();
  const x = Math.max(paper.x, crop.x);
  const y = Math.max(paper.y, crop.y);
  const width = Math.min(paper.x + paper.width, crop.x + crop.width) - x;
  const height = Math.min(paper.y + paper.height, crop.y + crop.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : paper;
}

function unit(page: PdfPage, lib: Lib) {
  const value = page.node.lookupMaybe(lib.PDFName.of('UserUnit'), lib.PDFNumber)?.asNumber() ?? 1;
  return Number.isFinite(value) && value > 0 ? value : 1;
}

/** Keep existing marks outside the source boundary hidden without destroying streams. */
function retainPreviousContentClip(page: PdfPage, box: ResizeBox, lib: Lib) {
  if (!page.node.Contents()) return;
  page.node.normalize();
  const make = (operators: import('pdf-lib').PDFOperator[]) => page.doc.context.register(
    lib.PDFContentStream.of(page.doc.context.obj({}), operators),
  );
  page.node.wrapContentStreams(
    make([lib.pushGraphicsState(), lib.rectangle(box.x, box.y, box.width, box.height), lib.clip(), lib.endPath()]),
    make([lib.popGraphicsState()]),
  );
}

export function applyPdfResizeAtOriginalScale(
  doc: import('pdf-lib').PDFDocument,
  lib: Lib,
  options: NativeResizeOptions,
): ResizeAtOriginalScalePlan[] {
  const pages = doc.getPages();
  const first = pages[0];
  if (!first) throw new Error('Cannot resize an empty PDF.');
  const firstView = visible(first);
  const firstUnit = unit(first, lib);
  const rotated = Math.abs(first.getRotation().angle % 180) === 90;
  const target = options.preset === 'MatchFirstPage'
    ? { width: (rotated ? firstView.height : firstView.width) * firstUnit,
        height: (rotated ? firstView.width : firstView.height) * firstUnit }
    : options.preset === 'Custom' ? options.customDimensions : PRESET_DIMENSIONS[options.preset];
  if (!target || ![target.width, target.height].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error('Custom preset requires valid positive width and height dimensions.');
  }
  const indices = options.pageIndices === undefined ? pages.map((_, i) => i) : [...new Set(options.pageIndices)];
  if (!indices.length) throw new Error('Select one or more pages to resize.');
  if (indices.some(i => !Number.isInteger(i) || !pages[i])) throw new Error('A selected resize page index is out of bounds.');
  const plans = indices.map(pageIndex => {
    const page = pages[pageIndex];
    throwIfAborted(options.signal, 'plan paper resize');
    const plan = options.strategy === 'fit' ? planResizeFit : planResizeAtOriginalScale;
    return plan({
      pageIndex, visible: visible(page), rotation: page.getRotation().angle,
      userUnit: unit(page, lib), target, orientation: options.orientation ?? 'preset',
      alignment: options.strategy === 'center' ? 'center' : 'top-left',
    });
  });
  const effective = plans.filter(plan => {
    const media = pages[plan.pageIndex].getMediaBox();
    return [plan.previous, media].some(box =>
      box.x !== plan.next.x || box.y !== plan.next.y || box.width !== plan.next.width || box.height !== plan.next.height);
  });
  if (options.strategy === 'fit') {
    applyNativeFitPlans(doc, lib, effective.map(plan => ({ ...plan, contentScale: plan.contentScale ?? 1 })));
    return effective.map(plan => {
      const page = pages[plan.pageIndex];
      const annots = page.node.Annots();
      const nativeMeasurements = page.node.has(lib.PDFName.of('VP')) || (annots?.asArray().some(ref => {
        const object = doc.context.lookup(ref);
        return object instanceof lib.PDFDict && object.has(lib.PDFName.of('Measure'));
      }) ?? false);
      return { ...plan, nativeMeasurements };
    });
  }
  for (const plan of effective) {
    throwIfAborted(options.signal, 'apply paper resize');
    const page = pages[plan.pageIndex];
    const { x, y, width, height } = plan.next;
    if (plan.exposesOutsidePreviousBoundary) retainPreviousContentClip(page, plan.previous, lib);
    for (const name of ['BleedBox', 'TrimBox', 'ArtBox'] as const) {
      const key = lib.PDFName.of(name);
      const existing = page.node.lookupMaybe(key, lib.PDFArray);
      if (!existing || existing.size() !== 4) continue;
      const current = existing.asRectangle();
      const left = Math.max(x, current.x);
      const bottom = Math.max(y, current.y);
      const right = Math.min(x + width, current.x + current.width);
      const top = Math.min(y + height, current.y + current.height);
      if (right <= left || top <= bottom) page.node.delete(key);
      else page.node.set(key, doc.context.obj([left, bottom, right, top]));
    }
    page.setMediaBox(x, y, width, height);
    page.setCropBox(x, y, width, height);
    // The original crop predates this paper size; use document Undo to restore it.
    page.node.delete(lib.PDFName.of('DocPlaneOriginalCropBox'));
  }
  return effective;
}
