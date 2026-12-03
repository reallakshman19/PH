import { useAnnotationStore } from '@/core/annotations/store';
import type { PdfAnnotation, ScaleCalibration } from '@/core/annotations/types';
import { useEngineeringData } from './store';
import type { EngineeringData } from './projectCodec';

const objectCache=new WeakMap<EngineeringData,PdfAnnotation[]>();

/** Legacy PDF geometry remains a read-only fallback, not a second source in editable totals. */
export function useEngineeringInputs() {
  const data=useEngineeringData();
  const legacy=useAnnotationStore(s=>s.annotations);
  const legacyCal=useAnnotationStore(s=>s.pageCalibrations);
  let objects=objectCache.get(data);
  if (!objects) {
    objects=[...data.objects];
    objectCache.set(data,objects);
  }
  const local = data.objects.length > 0 || Object.keys(data.calibrations).length > 0;
  return { data, legacy, annotations:objects.length ? objects : legacy,
    pageCalibrations:(local ? data.calibrations : legacyCal) as Record<number, ScaleCalibration> };
}
