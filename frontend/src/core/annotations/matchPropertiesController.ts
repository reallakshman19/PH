import { create } from 'zustand';
import { useAnnotationStore } from './store';
import { useEditorStore } from '../editor/store';
import { getDocumentSessionGeneration, useSessionStore } from '../session/store';
import { captureAppearance, type AppearanceSnapshot } from './appearance';
import type { AppearanceField } from './appearanceCapabilities';
import { planAppearanceTransfer } from './appearanceQueries';

interface MatchState {
  phase: 'idle' | 'source' | 'targets';
  source: AppearanceSnapshot | null;
  sourceId: string | null;
  generation: number;
  fields: readonly AppearanceField[] | undefined;
  clipboard: AppearanceSnapshot | null;
  message: string;
}
export const useMatchProperties = create<MatchState>(() => ({
  phase: 'idle', source: null, sourceId: null, generation: -1, fields: undefined, clipboard: null, message: '',
}));

export function cancelMatchProperties(): void {
  useMatchProperties.setState({ phase: 'idle', source: null, sourceId: null, generation: -1, message: '' });
}

export function matchPropertiesActive(): boolean {
  const state = useMatchProperties.getState();
  return state.phase !== 'idle' && state.generation === getDocumentSessionGeneration();
}

export function selectedAppearanceSource() {
  const state = useAnnotationStore.getState();
  if (state.selectedAnnotationIds.length !== 1) return undefined;
  return state.annotations.find(a => a.id === state.selectedAnnotationIds[0]);
}

export function beginMatchProperties(fields?: readonly AppearanceField[]): void {
  if (!useSessionStore.getState().documentKey) return;
  const selected = selectedAppearanceSource();
  const source = selected ? captureAppearance(selected) : null;
  const valid = !!source && Object.keys(source.properties).length > 0;
  useEditorStore.getState().setActiveTool('select');
  useAnnotationStore.getState().clearSelection();
  useMatchProperties.setState({
    phase: valid ? 'targets' : 'source', source: valid ? source : null,
    sourceId: valid ? selected!.id : null, generation: getDocumentSessionGeneration(),
    fields: fields ? [...fields] : undefined,
    message: valid ? 'Select destination objects; Esc or Done to finish.' : 'Select a source annotation or drawing.',
  });
}

export function handleMatchPropertiesPick(id: string): boolean {
  if (!matchPropertiesActive()) return false;
  const state = useMatchProperties.getState();
  const annotation = useAnnotationStore.getState().annotations.find(a => a.id === id);
  if (!annotation) return true;
  if (state.phase === 'source') {
    const snapshot = captureAppearance(annotation);
    if (!Object.keys(snapshot.properties).length) {
      useMatchProperties.setState({ message: 'No transferable properties on this object; select another source.' });
      return true;
    }
    useMatchProperties.setState({ phase: 'targets', source: snapshot, sourceId: id, message: 'Select destination objects; Esc or Done to finish.' });
    return true;
  }
  if (!state.source || id === state.sourceId) return true;
  const updates = planAppearanceTransfer(state.source, [annotation], state.fields);
  if (!updates.length) {
    useMatchProperties.setState({ message: 'No compatible changes on this destination; select another.' });
    return true;
  }
  void useAnnotationStore.getState().applyAppearancePatches(updates).then(changed => {
    const current = useMatchProperties.getState();
    if (matchPropertiesActive() && current.source === state.source) useMatchProperties.setState({ message: changed ? 'Properties matched. Select another destination or Done.' : 'No change applied. Select another destination.' });
  });
  return true;
}

export function copyAnnotationProperties(): boolean {
  const source = selectedAppearanceSource();
  if (!source) return false;
  const snapshot = captureAppearance(source);
  if (!Object.keys(snapshot.properties).length) return false;
  useMatchProperties.setState({ clipboard: snapshot });
  return true;
}

export function pasteAnnotationProperties(): Promise<boolean> {
  const clipboard = useMatchProperties.getState().clipboard;
  if (!clipboard) return Promise.resolve(false);
  const state = useAnnotationStore.getState();
  const ids = new Set(state.selectedAnnotationIds);
  const updates = planAppearanceTransfer(clipboard, state.annotations.filter(a => ids.has(a.id)));
  return state.applyAppearancePatches(updates, 'Paste annotation properties');
}

useEditorStore.subscribe((state, previous) => {
  if (state.activeTool !== 'select' || (state.activeMode !== previous.activeMode && state.activeMode !== 'annotate' && state.activeMode !== 'draw')) cancelMatchProperties();
});
useSessionStore.subscribe(() => {
  const state = useMatchProperties.getState();
  if (state.phase !== 'idle' && state.generation !== getDocumentSessionGeneration()) cancelMatchProperties();
});
