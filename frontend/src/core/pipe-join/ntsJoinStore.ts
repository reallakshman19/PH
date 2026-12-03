import { create } from 'zustand';
import { useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import { useAnnotationStore } from '@/core/annotations/store';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent } from '@/core/session/mutationOwner';
import { joinKey, MAX_NTS_JOINS, previewNtsJoins, type NtsJoin } from './ntsJoin';
import type { NtsJoinProjectV1 } from './ntsJoinProject';

const EMPTY: readonly NtsJoin[] = [];
type State = { generation: number; source: Uint8Array | null; joins: readonly NtsJoin[]; previous: readonly NtsJoin[] | null };
export const useNtsJoinStore = create<State>(() => ({ generation: -1, source: null, joins: EMPTY, previous: null }));
const activeBytes = () => {
  const { workingBytes, originalBytes } = useSessionStore.getState();
  return workingBytes ?? originalBytes;
};

export function restoreNtsJoins(project?: NtsJoinProjectV1) {
  useNtsJoinStore.setState({
    generation: getDocumentSessionGeneration(), source: activeBytes(), joins: project?.joins ?? EMPTY, previous: null,
  });
}

export function ntsJoinsNeedSourceRevision(bytes: Uint8Array | null | undefined): boolean {
  const state = useNtsJoinStore.getState();
  return state.generation === getDocumentSessionGeneration() && state.joins.length > 0 && state.source !== bytes;
}

export function captureNtsJoins(bytes: Uint8Array | null | undefined): readonly NtsJoin[] | undefined {
  const state = useNtsJoinStore.getState();
  return bytes && state.source === bytes && state.generation === getDocumentSessionGeneration() && state.joins.length
    ? state.joins : undefined;
}

export function captureNtsJoinPreview(limitMm: number) {
  const owner = captureDocumentMutationOwner();
  const state = useNtsJoinStore.getState();
  const source = activeBytes();
  const { annotations } = useAnnotationStore.getState();
  const { sourceIds } = useCanvasPresentation.getState();
  const pageNumber = owner.session.viewState.currentPage;
  const previous = captureNtsJoins(source) ?? EMPTY;
  return { owner, state, source, annotations, sourceIds, pageNumber,
    result: previewNtsJoins(annotations, pageNumber, limitMm, sourceIds, previous),
  };
}
export type NtsJoinPreview = ReturnType<typeof captureNtsJoinPreview>;

export function isNtsJoinPreviewCurrent(preview: NtsJoinPreview): boolean {
  const workspace = useCanvasPresentation.getState();
  return preview.source !== null && isDocumentMutationOwnerCurrent(preview.owner)
    && preview.source === activeBytes() && preview.annotations === useAnnotationStore.getState().annotations
    && preview.state === useNtsJoinStore.getState()
    && preview.pageNumber === useSessionStore.getState().viewState.currentPage
    && workspace.visible && workspace.view === 'piping' && workspace.sourceIds === preview.sourceIds;
}

export function applyNtsJoinPreview(preview: NtsJoinPreview, checked: ReadonlySet<string>) {
  if (!isNtsJoinPreviewCurrent(preview)) throw new Error('The drawing or selection changed. Preview the joins again.');
  if (ntsJoinsNeedSourceRevision(preview.source)) throw new Error('Existing joins belong to an earlier PDF revision.');
  const allowed = preview.result.candidates.filter(j => j.reason === 'ready' && checked.has(joinKey(j)));
  if (!allowed.length || allowed.length !== checked.size || preview.result.limited) return;
  const previous = captureNtsJoins(preview.source) ?? EMPTY;
  if (previous.length + allowed.length > MAX_NTS_JOINS) throw new Error('NTS project join limit reached.');
  const stored = allowed.map(({ pageNumber, a, b }): NtsJoin => ({ pageNumber, a, b }));
  useNtsJoinStore.setState({ generation: preview.owner.generation, source: preview.source,
    joins: [...previous, ...stored], previous });
}

export function undoNtsJoinBatch(): void {
  const state = useNtsJoinStore.getState();
  if (state.generation !== getDocumentSessionGeneration() || state.source !== activeBytes() || !state.previous) return;
  useNtsJoinStore.setState({ joins: state.previous, previous: null });
}
