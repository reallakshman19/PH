import { create } from 'zustand';
import { MAX_OFFSET_PT, type CadPathEdit, type CadProject } from '@/core/cad-geometry/cadProjectCodec';
import { activeCadSheet } from '@/core/engineering-canvas/standaloneDocument';
import { isPathTransform, samePathTransform } from '@/core/engineering-canvas/pathTransforms';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';

import type { ProjectZipCoverage } from './projectZipCoverage';

export interface CadEditCommand {
  id: string;
  before?: CadPathEdit;
  after?: CadPathEdit;
}
export type CadEditTransaction = readonly CadEditCommand[];
type State = {
  undo: readonly CadEditTransaction[];
  redo: readonly CadEditTransaction[];
  generation: number;
  source: Uint8Array | null;
  edits: readonly CadPathEdit[];
  zipCoverage: ProjectZipCoverage<CadPathEdit> | null;
};
export const useCadProjectEdits = create<State>(() => ({ generation: -1, source: null, edits: [], undo: [], redo: [], zipCoverage: null }));

const EMPTY_CAD_EDITS:readonly CadPathEdit[]=Object.freeze([]);

const activeBytes = () => {
  const { workingBytes, originalBytes } = useSessionStore.getState();
  return workingBytes ?? originalBytes;
};

export function restoreCadProjectEdits(project?: CadProject | null): void {
  const edits = project?.edits.map(e => ({ ...e })) ?? [];
  useCadProjectEdits.setState({ generation: getDocumentSessionGeneration(), source: activeBytes(), edits, undo: [], redo: [],
    zipCoverage: project ? { kind: 'opened', entries: edits } : null });
}

export function restoreStandaloneCadEdits(entries:readonly CadPathEdit[],opened:boolean):void {
  if(!activeCadSheet())throw Error('No standalone drawing is active.');
  const edits=[...entries];
  useCadProjectEdits.setState({generation:getDocumentSessionGeneration(),source:null,edits,undo:[],redo:[],
    zipCoverage:opened?{kind:'opened',entries:edits}:null});
}

export function editsForCadPreview(owner: DocumentMutationOwner): readonly CadPathEdit[] {
  const state = useCadProjectEdits.getState();
  return state.generation === owner.generation && state.source === activeBytes() && isDocumentMutationOwnerCurrent(owner)
    ? state.edits : EMPTY_CAD_EDITS;
}

export function sameCadPathEdit(a?: CadPathEdit, b?: CadPathEdit): boolean {
  return a === b || Boolean(a && b && a.pathId === b.pathId && a.pageNumber === b.pageNumber
    && a.pathSha256 === b.pathSha256 && a.x === b.x && a.y === b.y && a.hidden === b.hidden
    && samePathTransform(a.transform,b.transform)
    && a.nativeOrder===b.nativeOrder
    && JSON.stringify(a.appearance)===JSON.stringify(b.appearance)
    && (a.native===b.native || JSON.stringify(a.native)===JSON.stringify(b.native)));
}

/** Compute the entire transaction before publishing a single state update. */
function prepareCadTransaction(owner:DocumentMutationOwner,commands:CadEditTransaction):Partial<State> {
  if (!isDocumentMutationOwnerCurrent(owner)) throw new Error('The PDF changed. Open the CAD preview again.');
  const state=useCadProjectEdits.getState(), source=activeBytes();
  if (!source && !activeCadSheet()) throw new Error('There is no active drawing for this edit.');
  const sameSession=state.generation===owner.generation;
  if(sameSession&&state.source!==source&&state.edits.length)
    throw new Error('These CAD edits belong to an earlier PDF revision. They cannot be applied to the changed drawing.');
  const sameBasis=sameSession&&state.source===source;
  const current=new Map((sameBasis?state.edits:[]).map(edit=>[edit.pathId,edit]));
  const seen=new Set<string>();
  for(const {id,before,after} of commands){
    if(seen.has(id))throw new Error('A CAD transaction may modify each entity only once.');
    seen.add(id);
    if(!sameCadPathEdit(current.get(id),before))
      throw new Error('This path edit changed. Select the path again before editing it.');
    if(!source&&after&&(!after.native||after.pageNumber!==1))throw Error('Standalone drawings accept only authored native entities.');
    if(after&&(after.pathId!==id||!Number.isFinite(after.x)||!Number.isFinite(after.y)||
      Math.abs(after.x)>MAX_OFFSET_PT||Math.abs(after.y)>MAX_OFFSET_PT||
      (after.transform!==undefined&&!isPathTransform(after.transform))))
      throw new Error('The CAD path move is outside the supported preview range.');
    current.delete(id);
    if(after)current.set(id,after);
  }
  return {generation:owner.generation,source,edits:[...current.values()],
    ...(sameBasis?{}:{undo:[],redo:[]}),zipCoverage:sameBasis?state.zipCoverage:null};
}

export function replaceCadPreviewEdit(owner:DocumentMutationOwner,pathId:string,expected:CadPathEdit|undefined,next?:CadPathEdit):void {
  useCadProjectEdits.setState(prepareCadTransaction(owner,[{id:pathId,before:expected,after:next}]));
}

/** One batch is one undo item and one observable document state change. */
export function executeCadTransaction(owner:DocumentMutationOwner,commands:CadEditTransaction):void {
  const changes=commands.filter(c=>!sameCadPathEdit(c.before,c.after));
  if(!changes.length)return;
  const next=prepareCadTransaction(owner,changes);
  const state=useCadProjectEdits.getState();
  useCadProjectEdits.setState({...next,undo:[...(next.undo??state.undo),changes],redo:[]});
}

export function executeCadEdit(owner:DocumentMutationOwner,command:CadEditCommand):void {
  executeCadTransaction(owner,[command]);
}

export function stepCadEditHistory(owner:DocumentMutationOwner,direction:'undo'|'redo'):void {
  const state=useCadProjectEdits.getState();
  if(state.generation!==owner.generation||state.source!==activeBytes())return;
  const transaction=state[direction].at(-1);
  if(!transaction)return;
  const undo=direction==='undo';
  const commands=undo?transaction.map(c=>({id:c.id,before:c.after,after:c.before})):transaction;
  const next=prepareCadTransaction(owner,commands);
  useCadProjectEdits.setState({...next,...(undo
    ? {undo:state.undo.slice(0,-1),redo:[...state.redo,transaction]}
    : {undo:[...state.undo,transaction],redo:state.redo.slice(0,-1)})});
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
