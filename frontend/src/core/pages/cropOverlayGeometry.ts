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

export function remapCropWriter(element: WriterElementV2, change?: PageCropChange): WriterElementV2 {
  if (!change) return element;
  const { x, y } = change.shift;
  return { ...element, rect: { ...element.rect, x: element.rect.x + x, y: element.rect.y + y } };
}
