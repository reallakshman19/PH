import { create } from 'zustand';
import { getDocumentSessionGeneration } from '@/core/session/store';
import { useCanvasPresentation } from './canvasPresentation';

export type SourceRegionTool = 'mto' | 'ocr' | 'takeoff-geometry';

// Presentation only. Opening MTO has no PDF write or tool-selection side effects.
export const useTakeoffPresentation = create<{ generation: number | null; request: number; sourceRegionMode: SourceRegionTool | null }>(() => ({ generation: null, request: 0, sourceRegionMode: null }));
function openWorkspace(sourceRegionMode: SourceRegionTool | null) {
  useCanvasPresentation.getState().close();
  useTakeoffPresentation.setState(state => ({ generation: getDocumentSessionGeneration(), request: state.request + 1, sourceRegionMode }));
}
export function openTakeoffWorkspace() { openWorkspace(null); }
export function openOcrSourceRegions() { openWorkspace('ocr'); }
export function openTakeoffGeometrySources() { openWorkspace('takeoff-geometry'); }
export function openMtoSourceRegions() { openWorkspace('mto'); }
export function closeTakeoffWorkspace() {
  useTakeoffPresentation.setState({ generation: null, sourceRegionMode: null });
}
