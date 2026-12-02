import type { PdfAnnotation } from '@/core/annotations/types';
import { useAnnotationStore } from '@/core/annotations/store';
import { isDocumentMutationOwnerCurrent, isDocumentSessionOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { getCanvasGeometryKind, useCanvasPresentation } from './canvasPresentation';

export async function commitVectorPort(
  owner: DocumentMutationOwner,
  annotations: PdfAnnotation[],
  mode: 'pipe' | 'cad',
  label: string,
): Promise<'committed' | 'stale' | 'rejected' | 'no-geometry'> {
  if (!isDocumentMutationOwnerCurrent(owner)) return 'stale';
  const view = mode === 'pipe' ? 'piping' : 'shapes';
  const ids = new Set(annotations.filter((annotation) => getCanvasGeometryKind(annotation) === view).map((annotation) => annotation.id));
  if (ids.size === 0) return 'no-geometry';
  const saved = await useAnnotationStore.getState().addManyAnnotations(annotations, label);
  if (!isDocumentSessionOwnerCurrent(owner)) return 'stale';
  if (!saved) return 'rejected';
  const committedGeometryIds = useAnnotationStore.getState().annotations
    .filter((annotation) => ids.has(annotation.id)).map((annotation) => annotation.id);
  if (committedGeometryIds.length) useCanvasPresentation.getState().showGeometry(committedGeometryIds, view);
  return 'committed';
}
