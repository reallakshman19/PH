import { create } from 'zustand';
import { useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import { captureEngineeringData, currentPdfSourceBytes } from '@/core/engineering-workspace/store';
import type { EngineeringObject } from '@/core/engineering-workspace/projectCodec';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent } from '@/core/session/mutationOwner';
import { joinKey, MAX_NTS_JOINS, previewNtsJoins, type NtsJoin } from './ntsJoin';
import type { NtsJoinProjectV1 } from './ntsJoinProject';

const EMPTY: readonly NtsJoin[] = [];
export const EMPTY_JOIN_GEOMETRY: readonly EngineeringObject[] = [];
type State = {
  generation:number; source:Uint8Array|null; geometry:readonly EngineeringObject[]|null;
  joins:readonly NtsJoin[]; previous: readonly NtsJoin[]|null;
};
export const useNtsJoinStore=create<State>(()=>({generation:-1,source:null,geometry:null,joins:EMPTY,previous:null}));
const geometryFor = (bytes:Uint8Array|null|undefined) => {
  const objects=captureEngineeringData(bytes)?.objects;
  return objects?.length ? objects : EMPTY_JOIN_GEOMETRY;
};

export function restoreNtsJoins(project?:NtsJoinProjectV1) {
  const source=currentPdfSourceBytes();
  useNtsJoinStore.setState({generation:getDocumentSessionGeneration(),source,geometry:geometryFor(source),
    joins:project?.joins ?? EMPTY,previous:null});
}

export function ntsJoinsNeedSourceRevision(bytes:Uint8Array|null|undefined):boolean {
  const state=useNtsJoinStore.getState();
  return state.generation===getDocumentSessionGeneration() && state.joins.length>0 && state.source!==bytes;
}

export function visibleNtsJoins(state:State,geometry:readonly EngineeringObject[]):readonly NtsJoin[] {
  return state.geometry===geometry ? state.joins : state.joins.filter(join=>join.geometryBasis!=='canvas-mto');
}

export function ntsJoinsNeedGeometryRevision(bytes:Uint8Array|null|undefined):boolean {
  const state=useNtsJoinStore.getState();
  return !!bytes && state.generation===getDocumentSessionGeneration() && state.source===bytes
    && state.geometry!==geometryFor(bytes) && state.joins.some(join=>join.geometryBasis==='canvas-mto');
}

export function captureNtsJoins(bytes:Uint8Array|null|undefined):readonly NtsJoin[]|undefined {
  const state=useNtsJoinStore.getState();
  if (!bytes || state.source!==bytes || state.generation!==getDocumentSessionGeneration()) return undefined;
  const effective=visibleNtsJoins(state,geometryFor(bytes));
  return effective.length ? effective : undefined;
}

export function captureNtsJoinPreview(limitMm:number) {
  const owner=captureDocumentMutationOwner();
  const state=useNtsJoinStore.getState();
  const source=currentPdfSourceBytes();
  const annotations=geometryFor(source);
  if (!annotations.length) throw new Error('Port or trace Pipe Runs into Canvas/MTO before previewing NTS joins.');
  const { sourceIds, scopePage }=useCanvasPresentation.getState();
  const pageNumber=scopePage ?? owner.session.viewState.currentPage;
  const previous=captureNtsJoins(source) ?? EMPTY;
  return {owner,state,source,annotations,sourceIds,pageNumber,limitMm,
    result:previewNtsJoins(annotations,pageNumber,limitMm,sourceIds,previous)};
}
export type NtsJoinPreview=ReturnType<typeof captureNtsJoinPreview>;

export function isNtsJoinPreviewCurrent(preview:NtsJoinPreview):boolean {
  const workspace=useCanvasPresentation.getState();
  return !!preview.source && isDocumentMutationOwnerCurrent(preview.owner)
    && preview.source===currentPdfSourceBytes() && preview.annotations===geometryFor(preview.source)
    && preview.state===useNtsJoinStore.getState()
    && preview.pageNumber===(workspace.scopePage ?? useSessionStore.getState().viewState.currentPage)
    && workspace.visible && workspace.view==='piping' && workspace.sourceIds===preview.sourceIds;
}

export function applyNtsJoinPreview(preview:NtsJoinPreview,checked:ReadonlySet<string>) {
  if (!isNtsJoinPreviewCurrent(preview)) throw new Error('The Canvas geometry, drawing, or selection changed. Preview the joins again.');
  if (ntsJoinsNeedSourceRevision(preview.source)) throw new Error('Existing joins belong to an earlier PDF revision.');
  const allowed=preview.result.candidates.filter(j=>j.reason==='ready' && checked.has(joinKey(j)));
  if (!allowed.length || allowed.length!==checked.size || preview.result.limited) return;
  const previous=captureNtsJoins(preview.source) ?? EMPTY;
  if (previous.length+allowed.length>MAX_NTS_JOINS) throw new Error('NTS project join limit reached.');
  const stored=allowed.map(({pageNumber,a,b}):NtsJoin=>({pageNumber,a,b,geometryBasis:'canvas-mto',sheetToleranceMm:preview.limitMm}));
  useNtsJoinStore.setState({generation:preview.owner.generation,source:preview.source,geometry:preview.annotations,
    joins:[...previous,...stored],previous});
}

export function undoNtsJoinBatch():void {
  const state=useNtsJoinStore.getState(), source=currentPdfSourceBytes();
  if (state.generation!==getDocumentSessionGeneration() || state.source!==source
    || state.geometry!==geometryFor(source) || !state.previous) return;
  useNtsJoinStore.setState({joins:state.previous,previous:null});
}
