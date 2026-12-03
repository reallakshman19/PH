import { create } from 'zustand';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { checkSchematicBudget, type SchematicPage, type SchematicProjectV1 } from './schematicProjectCodec';

type SchematicState = { generation:number; bytes:Uint8Array|null; pages:readonly SchematicPage[] };
export const useSchematicProject = create<SchematicState>(() => ({generation:-1,bytes:null,pages:[]}));

const activeBytes = () => {
  const {workingBytes,originalBytes} = useSessionStore.getState();
  return workingBytes ?? originalBytes;
};

export function restoreSchematicProject(loaded?: SchematicProjectV1 | null): void {
  useSchematicProject.setState({generation:getDocumentSessionGeneration(),bytes:activeBytes(),pages:loaded?.pages ?? []});
}

export function commitSchematicPage(owner: DocumentMutationOwner, page: SchematicPage, previous?: SchematicPage): void {
  if (!isDocumentMutationOwnerCurrent(owner)) throw new Error('The PDF changed. Reopen the schematic preview.');
  const bytes = activeBytes();
  if (!bytes) throw new Error('There is no PDF source for this schematic review.');
  const state = useSchematicProject.getState();
  if (state.generation === owner.generation && state.bytes !== bytes && state.pages.length) {
    throw new Error('The current schematic belongs to an earlier PDF revision. It was not applied to the changed drawing.');
  }
  const existing = state.generation === owner.generation && state.bytes === bytes ? state.pages : [];
  if (existing.find(p => p.pageNumber === page.pageNumber) !== previous) {
    throw new Error('The schematic changed. Review the latest version before editing it.');
  }
  const pages = existing.filter(p => p.pageNumber !== page.pageNumber);
  if (page.graph.nodes.length) pages.push(page);
  pages.sort((a,b) => a.pageNumber-b.pageNumber);
  checkSchematicBudget(pages);
  useSchematicProject.setState({generation:owner.generation,bytes,pages});
}

export function captureSchematicPages(bytes: Uint8Array|null|undefined): readonly SchematicPage[] | undefined {
  const state = useSchematicProject.getState();
  return state.generation === getDocumentSessionGeneration() && state.bytes === bytes && state.pages.length
    ? state.pages : undefined;
}

export function schematicNeedsOriginalRevision(bytes: Uint8Array|null|undefined): boolean {
  const state = useSchematicProject.getState();
  return state.generation === getDocumentSessionGeneration() && state.bytes !== bytes && state.pages.length > 0;
}
