import { create } from 'zustand';
import type { PdfAnnotation } from '@/core/annotations/types';
import { getAnnotationPageVertices } from '@/core/annotations/pointsSpace';
import { isPipeEligibleAnnotation } from '@/core/pipeline-geometry/pipelineCoordinateExport';
import { getDocumentSessionGeneration } from '@/core/session/store';

export type CanvasView = 'piping' | 'shapes' | 'modeling';
export const CANVAS_VIEW_LABELS:Record<CanvasView,string>={
  piping:'Pipe Runs',shapes:'CAD Shapes',modeling:'Extrusion & Embedded 3D',
};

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
  draftingOnSheet: boolean;
  openSheetDrafting: () => void;
  closeSheetDrafting: () => void;
  sourceIds: string[] | null;
  scopePage: number | undefined;
  view: CanvasView;
  history: readonly CanvasView[];
  open: () => void;
  close: () => void;
  openSourceScene: () => void;
  showGeometry: (annotationIds: string[], view: CanvasView, scopePage?: number) => void;
  setView: (view: CanvasView) => void;
  goBack: () => boolean;
  resetSource: () => void;
}

export const useCanvasPresentation = create<CanvasPresentation>((set,get) => ({
  generation: null,
  visible: false,
  draftingOnSheet: false,
  sourceIds: null,
  scopePage: undefined,
  view: 'piping',
  history: [],
  open: () => set((state) => {
    const generation = getDocumentSessionGeneration();
    return state.generation === generation
      ? { visible: true, draftingOnSheet: false }
      : { generation, visible: true, draftingOnSheet: false, sourceIds: null, scopePage:undefined, view: 'piping', history: [] };
  }),
  close: () => set({ visible: false, draftingOnSheet: false }),
  openSheetDrafting: () => {
    if (get().visible && get().generation === getDocumentSessionGeneration()) set({ draftingOnSheet: true });
  },
  closeSheetDrafting: () => set({ draftingOnSheet: false }),
  openSourceScene: () => set({ generation: getDocumentSessionGeneration(), visible: true, draftingOnSheet: false, sourceIds: null, scopePage:undefined, view: 'shapes', history: [] }),
  showGeometry: (sourceIds, view, scopePage) => set({
    generation: getDocumentSessionGeneration(), visible: true, draftingOnSheet: false, sourceIds, scopePage, view, history: [],
  }),
  setView: (view) => set(state=>state.view===view?state:{view,history:[...state.history.slice(-15),state.view]}),
  goBack: () => {
    const {generation,history}=get(),view=history.at(-1);
    if(!view||generation!==getDocumentSessionGeneration())return false;
    set({view,history:history.slice(0,-1)});
    return true;
  },
  resetSource: () => set({ sourceIds: null, scopePage:undefined, history: [] }),
}));
