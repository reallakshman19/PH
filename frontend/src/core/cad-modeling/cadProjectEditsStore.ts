import { create } from 'zustand';
import { MAX_CAD_PROJECT_EDITS, MAX_OFFSET_PT, type CadPathEdit, type CadProjectV1 } from '@/core/cad-geometry/cadProjectCodec';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';

import type { ProjectZipCoverage } from './projectZipCoverage';

type State = {
  generation: number;
  source: Uint8Array | null;
  edits: readonly CadPathEdit[];
  zipCoverage: ProjectZipCoverage<CadPathEdit> | null;
};
export const useCadProjectEdits = create<State>(() => ({ generation: -1, source: null, edits: [], zipCoverage: null }));

const activeBytes = () => {
  const { workingBytes, originalBytes } = useSessionStore.getState();
  return workingBytes ?? originalBytes;
};

export function restoreCadProjectEdits(project?: CadProjectV1 | null): void {
  const edits = project?.edits.map(e => ({ ...e })) ?? [];
  useCadProjectEdits.setState({ generation: getDocumentSessionGeneration(), source: activeBytes(), edits,
    zipCoverage: project ? { kind: 'opened', entries: edits } : null });
}

export function editsForCadPreview(owner: DocumentMutationOwner): readonly CadPathEdit[] {
  const state = useCadProjectEdits.getState();
  return state.generation === owner.generation && state.source === activeBytes() && isDocumentMutationOwnerCurrent(owner)
    ? state.edits : [];
}

export function sameCadPathEdit(a?: CadPathEdit, b?: CadPathEdit): boolean {
  return a === b || Boolean(a && b && a.pathId === b.pathId && a.pageNumber === b.pageNumber
    && a.pathSha256 === b.pathSha256 && a.x === b.x && a.y === b.y && a.hidden === b.hidden);
}

export function replaceCadPreviewEdit(
  owner: DocumentMutationOwner, pathId: string, expected: CadPathEdit | undefined, next?: CadPathEdit,
): void {
  if (!isDocumentMutationOwnerCurrent(owner)) throw new Error('The PDF changed. Open the CAD preview again.');
  const state = useCadProjectEdits.getState();
  const source = activeBytes();
  if (!source) throw new Error('There is no PDF source for this edit.');
  const sameSession = state.generation === owner.generation;
  if (sameSession && state.source !== source && state.edits.length) {
    throw new Error('These CAD edits belong to an earlier PDF revision. They cannot be applied to the changed drawing.');
  }
  const current = sameSession && state.source === source ? state.edits : [];
  const index = current.findIndex(edit => edit.pathId === pathId);
  if (!sameCadPathEdit(current[index], expected)) {
    throw new Error('This path edit changed. Select the path again before editing it.');
  }
  if (next && (next.pathId !== pathId || Math.abs(next.x) > MAX_OFFSET_PT || Math.abs(next.y) > MAX_OFFSET_PT
    || !Number.isFinite(next.x) || !Number.isFinite(next.y))) {
    throw new Error('The CAD path move is outside the supported preview range.');
  }
  if (next && index === -1 && current.length >= MAX_CAD_PROJECT_EDITS) {
    throw new Error('This project reached the CAD edit limit. Existing edits are unchanged.');
  }
  const edits = current.filter(e => e.pathId !== pathId);
  if (next) edits.push(next);
  useCadProjectEdits.setState({ generation: owner.generation, source, edits,
    zipCoverage: sameSession && state.source === source ? state.zipCoverage : null });
}

export function captureCadProjectEdits(bytes: Uint8Array | null | undefined): readonly CadPathEdit[] | undefined {
  const state = useCadProjectEdits.getState();
  if (state.generation !== getDocumentSessionGeneration() || !state.edits.length) return undefined;
  // Do not prevent an independent Save Project because the user edited or reordered the PDF.
  // The ZIP exporter compares the old and new exact bytes and reports an omission explicitly.
  if (!bytes || state.source !== bytes) return undefined;
  return state.edits;
}

export function cadProjectEditsNeedSourceRevision(bytes: Uint8Array | null | undefined): boolean {
  const s = useCadProjectEdits.getState();
  return s.generation === getDocumentSessionGeneration() && s.edits.length > 0 && s.source !== bytes;
}


/** Receipt for the immutable exported payload, never for edits made while packing the ZIP. */
export function noteCadProjectZipHandoff(
  generation: number, source: Uint8Array | null | undefined, entries: readonly CadPathEdit[] | undefined,
): void {
  const state = useCadProjectEdits.getState();
  if (!source || generation !== getDocumentSessionGeneration() || state.generation !== generation
    || state.source !== source || activeBytes() !== source) return;
  if (!entries?.length && !state.edits.length && !state.zipCoverage) return;
  useCadProjectEdits.setState({ zipCoverage: { kind: 'handed-off', entries: entries ?? [] } });
}
