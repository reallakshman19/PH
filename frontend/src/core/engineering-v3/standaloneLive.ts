import { useSyncExternalStore } from 'react';
import { editsForCadPreview } from '../cad-modeling/cadProjectEditsStore';
import { downloadBlob } from '../document/download';
import { activeCadSheet, useActiveStandaloneCad, type CadSheet } from '../engineering-canvas/standaloneDocument';
import { captureDocumentMutationOwner, assertDocumentMutationOwner } from '../session/mutationOwner';

import type { EditSession } from './editing';
import { engineeringSessions } from './projectSessions';

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const standaloneV3Key = (sheet: CadSheet) => JSON.stringify([
  sheet.id, 'standalone-' + sheet.id, { x: 0, y: 0, width: sheet.width, height: sheet.height },
]);
export const currentStandaloneV3 = (sheet: CadSheet) => engineeringSessions(sheet.id).get(standaloneV3Key(sheet));

export function useStandaloneV3History(): EditSession | undefined {
  const sheet = useActiveStandaloneCad();
  return useSyncExternalStore(subscribe, () => sheet ? currentStandaloneV3(sheet) : undefined, () => undefined);
}

export function publishStandaloneV3(sheet: CadSheet, session: EditSession): void {
  const base = session.present.base;
  const {documentId,revision,region}=base.acquired.input;
  if (documentId !== sheet.id || JSON.stringify([revision,region.id,region.rect]) !== standaloneV3Key(sheet)) {
    throw new Error('The engineering drawing does not belong to the active CAD sheet.');
  }
  engineeringSessions(sheet.id).set(standaloneV3Key(sheet), session);
  for (const listener of listeners) listener();
}

export function stepStandaloneV3(sheet: CadSheet, direction: 'undo' | 'redo'): void {
  void import('./editing').then(({undoEngineering,redoEngineering}) => {
    if (activeCadSheet() !== sheet) return;
    const current = currentStandaloneV3(sheet);
    if (!current) return;
    const next = direction === 'undo' ? undoEngineering(current) : redoEngineering(current);
    if (next === current) return;
    publishStandaloneV3(sheet, next);
    if (typeof indexedDB !== 'undefined') return import('./projectPersistence').then(({persistProject}) =>
      persistProject(sheet.id, engineeringSessions(sheet.id)));
  }).catch(() => {
    // If local persistence is unavailable, the edit stays active and exportable.
  });
}

export function standaloneV3FileName(sheet: CadSheet): string {
  const stem = sheet.title.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'drawing';
  return stem + '.v3.zip';
}

/** Snapshot the same V3 state used by the viewport and history. The legacy
 * native store is only a seed for an imported drawing before its first mount. */
export async function captureStandaloneV3File(sheet: CadSheet) {
  const owner = captureDocumentMutationOwner();
  if (activeCadSheet() !== sheet) throw new Error('The active CAD drawing changed.');
  let current = currentStandaloneV3(sheet);
  if (!current && typeof indexedDB !== 'undefined') {
    const {loadProject}=await import('./projectPersistence');
    const recovered = await loadProject(sheet.id);
    assertDocumentMutationOwner(owner);
    const row = recovered?.regions.find(region => region.key === standaloneV3Key(sheet));
    current = currentStandaloneV3(sheet) ?? (row ? {present:row.document,past:[],future:[]} : undefined);
  }
  if(!current){
    const {standaloneV3Session}=await import('./standalone');
    assertDocumentMutationOwner(owner);
    current=currentStandaloneV3(sheet)??standaloneV3Session(sheet, editsForCadPreview(owner));
  }
  const {saveStandaloneV3File}=await import('./standaloneFile');
  const archive = await saveStandaloneV3File(sheet, current);
  const bytes=new Uint8Array(await archive.arrayBuffer());
  assertDocumentMutationOwner(owner);
  return { bytes, blob: archive, name: standaloneV3FileName(sheet) };
}

export async function downloadCurrentStandaloneV3(sheet: CadSheet): Promise<void> {
  const { blob, name } = await captureStandaloneV3File(sheet);
  downloadBlob(blob, name);
}
