import { create } from 'zustand';
import type { PdfAnnotation } from '@/core/annotations/types';
import { getAnnotationPageVertices } from '@/core/annotations/pointsSpace';
import { isPipeEligibleAnnotation } from '@/core/pipeline-geometry/pipelineCoordinateExport';
import { getDocumentSessionGeneration } from '@/core/session/store';

export type CanvasView = 'piping' | 'shapes' | 'modeling';

export function getCanvasGeometryKind(annotation: PdfAnnotation): 'piping' | 'shapes' | null {
  if (annotation.data.isPipeRun || (!annotation.data.importedFromPdfVector && !annotation.data.importedFromRasterTrace && isPipeEligibleAnnotation(annotation))) {
    return isPipeEligibleAnnotation(annotation) ? 'piping' : null;
  }
  return getCanvasShapePoints(annotation).length > 1 ? 'shapes' : null;
}

export function getCanvasShapePoints(annotation: PdfAnnotation) {
  if (annotation.type === 'shape-rect') {
    const { x, y, width, height } = annotation.rect;
    return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }, { x, y }];
  }
  if (annotation.type === 'shape-ellipse') {
    const { x, y, width, height } = annotation.rect;
    return Array.from({ length: 33 }, (_, i) => {
      const angle = i / 32 * 2 * Math.PI;
      return { x: x + width * (1 + Math.cos(angle)) / 2, y: y + height * (1 + Math.sin(angle)) / 2 };
    });
  }
  if (!['shape-polygon', 'area-takeoff', 'line', 'arrow', 'perimeter-takeoff'].includes(annotation.type)) return [];
  const points = getAnnotationPageVertices(annotation);
  if (points.length > 2 && (annotation.type === 'shape-polygon' || annotation.type === 'area-takeoff')) {
    return [...points, points[0]];
  }
  return points;
}

interface CanvasPresentation {
  generation: number | null;
  visible: boolean;
  sourceIds: string[] | null;
  view: CanvasView;
  open: () => void;
  close: () => void;
  openSourceScene: () => void;
  showGeometry: (annotationIds: string[], view: CanvasView) => void;
  setView: (view: CanvasView) => void;
  resetSource: () => void;
}

export const useCanvasPresentation = create<CanvasPresentation>((set) => ({
  generation: null,
  visible: false,
  sourceIds: null,
  view: 'piping',
  open: () => set((state) => {
    const generation = getDocumentSessionGeneration();
    return state.generation === generation
      ? { visible: true }
      : { generation, visible: true, sourceIds: null, view: 'piping' };
  }),
  close: () => set({ visible: false }),
  openSourceScene: () => set({ generation: getDocumentSessionGeneration(), visible: true, sourceIds: null, view: 'shapes' }),
  showGeometry: (sourceIds, view) => set({
    generation: getDocumentSessionGeneration(), visible: true, sourceIds, view,
  }),
  setView: (view) => set({ view }),
  resetSource: () => set({ sourceIds: null }),
}));
