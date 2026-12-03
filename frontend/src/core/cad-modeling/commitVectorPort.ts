import type { PdfAnnotation } from '@/core/annotations/types';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { getCanvasGeometryKind, useCanvasPresentation } from './canvasPresentation';
import { addEngineeringObjects } from '@/core/engineering-workspace/store';
import { isEngineeringType } from '@/core/engineering-workspace/projectCodec';

export function commitVectorPort(
  owner: DocumentMutationOwner, annotations: PdfAnnotation[], mode: 'pipe' | 'cad', scopePage?:number,
): 'committed' | 'stale' | 'no-geometry' {
  if (!isDocumentMutationOwnerCurrent(owner)) return 'stale';
  const view=mode==='pipe' ? 'piping' : 'shapes';
  if (!annotations.some(annotation=>getCanvasGeometryKind(annotation)===view)) return 'no-geometry';
  const candidates=annotations.filter(a=>isEngineeringType(a.type));
  const origin=candidates.some(a=>a.data.importedFromRasterTrace) ? 'raster' : 'vector';
  const committed=addEngineeringObjects(owner,candidates,origin);
  useCanvasPresentation.getState().showGeometry(committed.filter(a=>getCanvasGeometryKind(a)===view).map(a=>a.id),view,scopePage);
  return 'committed';
}
