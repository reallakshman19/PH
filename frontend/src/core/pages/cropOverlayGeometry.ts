import type { PdfAnnotation, Point2D } from '@/core/annotations/types';
import { normalizeAnnotationGeometry } from '@/core/annotations/normalized';
import type { PageCropChange } from '@/core/pdf-mutation/pdfMarginCropping';
import type { WriterElementV2 } from '@/core/writer-v2/types';

/** Crop changes the viewport origin, not the underlying PDF coordinates. */
export function remapCropAnnotation(annotation: PdfAnnotation, change?: PageCropChange): PdfAnnotation {
  if (!change) return annotation;
  const { x, y } = change.shift;
  const translate = (point: Point2D) => ({ x: point.x + x, y: point.y + y });
  const movePairs = (points: number[]) => points.map((coordinate, index) => coordinate + (index % 2 === 0 ? x : y));
  const rect = { ...annotation.rect, ...translate(annotation.rect) };
  const data = { ...annotation.data };
  if (data.p1) data.p1 = translate(data.p1);
  if (data.p2) data.p2 = translate(data.p2);
  if (data.anchor) data.anchor = translate(data.anchor);
  if (data.knee) data.knee = translate(data.knee);
  if (data.leaders) {
    data.leaders = data.leaders.map(leader => ({
      ...leader, anchor: translate(leader.anchor), ...(leader.knee ? { knee: translate(leader.knee) } : {}),
    }));
  }
  if (data.points && (data.coordinateSpace === 'page' ||
    (data.coordinateSpace !== 'rect-local' && annotation.type !== 'line' && annotation.type !== 'arrow'))) {
    data.points = movePairs(data.points);
  }
  if (data.paths) data.paths = data.paths.map(movePairs);
  const translated = { ...annotation, rect, data };
  data.normalizedGeometry = normalizeAnnotationGeometry(translated, {
    width: change.displayWidth, height: change.displayHeight,
  });
  return translated;
}

function writerShift(change: PageCropChange) {
  const oldHeight = (change.rotation % 180 ? change.previous.width : change.previous.height) * change.userUnit;
  return { x: change.shift.x, y: change.displayHeight - oldHeight - change.shift.y };
}

function moveWriterRect(rect: WriterElementV2['rect'], change: PageCropChange) {
  const shift = writerShift(change);
  return { ...rect, x: rect.x + shift.x, y: rect.y + shift.y };
}

function writerBasis(change: PageCropChange) {
  return { x: change.next.x, y: change.next.y, rotation: change.rotation, userUnit: change.userUnit,
    width: change.displayWidth, height: change.displayHeight };
}

export function remapCropWriter(element: WriterElementV2, changes: ReadonlyMap<number, PageCropChange>): WriterElementV2 {
  const change = changes.get(element.pageIndex);
  const slots = element.pdfFlowSlots;
  if (!change && !slots?.some(slot => changes.has(slot.pageIndex))) return element;
  const anchor = element.callout?.anchorPoint;
  const shift = change ? writerShift(change) : null;
  return {
    ...element,
    rect: change ? moveWriterRect(element.rect, change) : element.rect,
    ...(change && element.pdfFlowBasis ? { pdfFlowBasis: writerBasis(change) } : {}),
    ...(shift && anchor && element.callout ? { callout: { ...element.callout, anchorPoint: { x: anchor.x + shift.x, y: anchor.y + shift.y } } } : {}),
    ...(slots ? { pdfFlowSlots: slots.map(slot => {
      const slotChange = changes.get(slot.pageIndex);
      return slotChange ? { ...slot, rect: moveWriterRect(slot.rect, slotChange), basis: writerBasis(slotChange) } : slot;
    }) } : {}),
  };
}
