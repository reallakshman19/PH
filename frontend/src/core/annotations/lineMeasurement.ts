import type { PdfAnnotation } from './types';

export function getLineMeasurementKind(
  annotation: Pick<PdfAnnotation, 'type' | 'data'>,
): 'perimeter-takeoff' | 'dimension' | undefined {
  const { type, data } = annotation;
  if (data.nativeLineIntent === 'geometry' || data.nativeLineIntent === 'native-measurement') {
    return undefined;
  }
  if (type === 'perimeter-takeoff' || (type === 'line' && data.isPipeRun === true)) {
    return 'perimeter-takeoff';
  }
  if (type === 'line' && data.isDimension === true) return 'dimension';
  return undefined;
}
