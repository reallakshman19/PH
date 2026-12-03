import { create } from 'zustand';
import { getDocumentSessionGeneration } from '@/core/session/store';
import { useCanvasPresentation } from './canvasPresentation';

// Presentation only. Opening MTO has no PDF write or tool-selection side effects.
export const useTakeoffPresentation = create<{ generation: number | null; request: number; sourceOcr: boolean }>(() => ({ generation: null, request: 0, sourceOcr: false }));
function openWorkspace(sourceOcr: boolean) {
  useCanvasPresentation.getState().close();
  useTakeoffPresentation.setState(state => ({ generation: getDocumentSessionGeneration(), request: state.request + 1, sourceOcr }));
}
export function openTakeoffWorkspace() { openWorkspace(false); }
export function openOcrSourceRegions() { openWorkspace(true); }
export function closeTakeoffWorkspace() {
  useTakeoffPresentation.setState({ generation: null, sourceOcr: false });
}
