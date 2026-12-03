import { create } from 'zustand';
import { getDocumentSessionGeneration } from '@/core/session/store';
import { useCanvasPresentation } from './canvasPresentation';

// Presentation only. Opening MTO has no PDF write or tool-selection side effects.
export const useTakeoffPresentation = create<{ generation: number | null; request: number }>(() => ({ generation: null, request: 0 }));
export function openTakeoffWorkspace() {
  useCanvasPresentation.getState().close();
  useTakeoffPresentation.setState(state => ({ generation: getDocumentSessionGeneration(), request: state.request + 1 }));
}
export function closeTakeoffWorkspace() {
  useTakeoffPresentation.setState({ generation: null });
}
