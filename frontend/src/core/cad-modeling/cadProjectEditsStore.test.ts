import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureDocumentMutationOwner } from '@/core/session/mutationOwner';
import { useSessionStore } from '@/core/session/store';
import { draftNativePath } from '@/core/engineering-canvas/nativePaths';
import { filletNativeLines } from '@/core/engineering-canvas/pathConstruction';
import type { CadPathEdit } from '@/core/cad-geometry/cadProjectCodec';
import { captureCadProjectEdits, editsForCadPreview, executeCadEdit, executeCadTransaction, stepCadEditHistory, noteCadProjectZipHandoff, replaceCadPreviewEdit, sameCadPathEdit, restoreCadProjectEdits, useCadProjectEdits } from './cadProjectEditsStore';

import { countProjectZipChanges } from './projectZipCoverage';

const first='cad-op-path-1-1', other='cad-op-path-1-2';
const edit=(pathId:string,x:number,hidden=false):CadPathEdit=>({
  pathId,pageNumber:1,pathSha256:'sha256:'+'a'.repeat(64),x,y:-8.25,hidden,
});

describe('source-path scoped edits',()=>{
  const savedSession=useSessionStore.getState(),savedEdits=useCadProjectEdits.getState();
  beforeEach(()=>{
    useSessionStore.setState({workingBytes:new Uint8Array([1])});
    restoreCadProjectEdits(null);
  });
  afterEach(()=>{
    useSessionStore.setState(savedSession);
    useCadProjectEdits.setState(savedEdits);
  });

  it('returns a stable empty snapshot before the CAD store has been initialized for the current document',()=>{
    const owner=captureDocumentMutationOwner();
    useCadProjectEdits.setState({generation:owner.generation-1});
    const captured=editsForCadPreview(owner);
    expect(captured).toEqual([]);
    expect(editsForCadPreview(owner)).toBe(captured);
    executeCadEdit(owner,{id:first,after:edit(first,2)});
    expect(editsForCadPreview(owner)).not.toBe(captured);
    expect(editsForCadPreview(owner)).toHaveLength(1);
  });
  it('replays reversible edits without changing a neighboring path',()=>{
    const owner=captureDocumentMutationOwner(),a=edit(first,12.5),b=edit(other,4),h={...a,hidden:true};
    replaceCadPreviewEdit(owner,first,undefined,a);
    replaceCadPreviewEdit(owner,other,undefined,b);
    replaceCadPreviewEdit(owner,first,a,h);
    replaceCadPreviewEdit(owner,first,h,a);
    expect(editsForCadPreview(owner)).toEqual(expect.arrayContaining([a,b]));
    replaceCadPreviewEdit(owner,first,a,undefined);
    expect(editsForCadPreview(owner)).toEqual([b]);
  });
  it('keeps transform history at document scope, including redo and reset',()=>{
    const owner=captureDocumentMutationOwner(),a=edit(first,12.5);
    const transformed:CadPathEdit={...a,transform:[0,1,-1,0,20,0]};
    executeCadEdit(owner,{id:first,after:a});
    executeCadEdit(owner,{id:first,before:a,after:transformed});
    expect(editsForCadPreview(owner)).toEqual([transformed]);
    stepCadEditHistory(owner,'undo');
    expect(editsForCadPreview(owner)).toEqual([a]);
    stepCadEditHistory(owner,'redo');
    expect(editsForCadPreview(owner)).toEqual([transformed]);
    stepCadEditHistory(owner,'undo');
    executeCadEdit(owner,{id:first,before:a,after:undefined});
    expect(useCadProjectEdits.getState().redo).toEqual([]);
    expect(editsForCadPreview(owner)).toEqual([]);
    stepCadEditHistory(owner,'undo');
    expect(editsForCadPreview(owner)).toEqual([a]);
    restoreCadProjectEdits(null);
    expect(useCadProjectEdits.getState().undo).toEqual([]);
  });
  it('creates and deletes independent native geometry with undo and redo',()=>{
    const owner=captureDocumentMutationOwner(),id='cad-local-path-1-'+'a'.repeat(32);
    const native:CadPathEdit={...edit(id,0),y:0,nativeOrder:0,
      native:draftNativePath('line',[{x:0,y:0},{x:10,y:10}])};
    executeCadEdit(owner,{id,after:native});
    expect(editsForCadPreview(owner)).toEqual([native]);
    executeCadEdit(owner,{id,before:native});
    expect(editsForCadPreview(owner)).toEqual([]);
    stepCadEditHistory(owner,'undo');
    expect(editsForCadPreview(owner)).toEqual([native]);
    stepCadEditHistory(owner,'undo');
    expect(editsForCadPreview(owner)).toEqual([]);
    stepCadEditHistory(owner,'redo');
    expect(editsForCadPreview(owner)).toEqual([native]);
    stepCadEditHistory(owner,'redo');
    expect(editsForCadPreview(owner)).toEqual([]);
  });
  it('publishes a multi-entity transaction atomically and undoes it as one item',()=>{
    const owner=captureDocumentMutationOwner(),a=edit(first,2),b=edit(other,3);
    let notifications=0;
    const stop=useCadProjectEdits.subscribe(()=>{notifications++;});
    try{
      executeCadTransaction(owner,[{id:first,after:a},{id:other,after:b}]);
      expect(notifications).toBe(1);
      expect(useCadProjectEdits.getState().undo).toHaveLength(1);
      expect(editsForCadPreview(owner)).toEqual([a,b]);
      expect(()=>executeCadTransaction(owner,[
        {id:first,before:a,after:edit(first,20)},
        {id:other,before:undefined,after:edit(other,40)},
      ])).toThrow('This path edit changed');
      expect(notifications).toBe(1);
      expect(editsForCadPreview(owner)).toEqual([a,b]);
      stepCadEditHistory(owner,'undo');
      expect(notifications).toBe(2);
      expect(editsForCadPreview(owner)).toEqual([]);
      stepCadEditHistory(owner,'redo');
      expect(notifications).toBe(3);
      expect(editsForCadPreview(owner)).toEqual([a,b]);
    }finally{stop();}
  });
  it('restores both corner lines and removes the fillet in a single undo',()=>{
    const owner=captureDocumentMutationOwner();
    const id=(n:string)=>'cad-local-path-1-'+n.repeat(32);
    const a:CadPathEdit={...edit(id('a'),0),y:0,nativeOrder:0,
      native:draftNativePath('line',[{x:10,y:0},{x:0,y:0}])};
    const b:CadPathEdit={...edit(id('b'),0),y:0,nativeOrder:1,
      native:draftNativePath('line',[{x:0,y:0},{x:0,y:10}])};
    executeCadTransaction(owner,[{id:a.pathId,after:a},{id:b.pathId,after:b}]);
    const [left,right,arc]=filletNativeLines(a.native!,b.native!,2);
    const aa={...a,native:left},bb={...b,native:right},cc={...a,pathId:id('c'),native:arc,nativeOrder:2};
    executeCadTransaction(owner,[{id:a.pathId,before:a,after:aa},{id:b.pathId,before:b,after:bb},{id:cc.pathId,after:cc}]);
    expect(editsForCadPreview(owner)).toEqual([aa,bb,cc]);
    stepCadEditHistory(owner,'undo');
    expect(editsForCadPreview(owner)).toEqual([a,b]);
    stepCadEditHistory(owner,'redo');
    expect(editsForCadPreview(owner)).toEqual([aa,bb,cc]);
  });
  it('rejects a stale command, changed PDF or out-of-range move without touching state',()=>{
    const owner=captureDocumentMutationOwner(),a=edit(first,6);
    replaceCadPreviewEdit(owner,first,undefined,a);
    expect(()=>replaceCadPreviewEdit(owner,first,undefined,edit(first,22))).toThrow('This path edit changed');
    expect(()=>replaceCadPreviewEdit(owner,first,a,edit(first,15000))).toThrow('outside');
    expect(editsForCadPreview(owner)).toEqual([a]);
    useSessionStore.setState({workingBytes:new Uint8Array([2])});
    expect(()=>replaceCadPreviewEdit(owner,first,a,undefined)).toThrow('The PDF changed');
    expect(useCadProjectEdits.getState().edits).toEqual([a]);
  });
});

describe('project ZIP download coverage', () => {
  const savedSession = useSessionStore.getState(), savedEdits = useCadProjectEdits.getState();
  beforeEach(() => {
    useSessionStore.setState({ workingBytes: new Uint8Array([10]) });
    restoreCadProjectEdits(null);
  });
  afterEach(() => {
    useSessionStore.setState(savedSession);
    useCadProjectEdits.setState(savedEdits);
  });

  it('does not mark a later edit or removal as included in an in-flight ZIP', () => {
    const owner = captureDocumentMutationOwner(), source = owner.session.workingBytes;
    const original = edit(first, 12.5), added = edit(other, 9);
    replaceCadPreviewEdit(owner, first, undefined, original);
    const captured = captureCadProjectEdits(source);
    replaceCadPreviewEdit(owner, first, original, undefined);
    replaceCadPreviewEdit(owner, other, undefined, added);
    noteCadProjectZipHandoff(owner.generation, source, captured);
    const { edits, zipCoverage } = useCadProjectEdits.getState();
    expect(zipCoverage).toEqual({ kind:'handed-off', entries: [original] });
    expect(countProjectZipChanges(edits, zipCoverage, e => e.pathId, sameCadPathEdit)).toBe(2);
  });

  it('compares by path identity across undo reordering and invalidates stale handoffs', () => {
    const owner = captureDocumentMutationOwner(), source = owner.session.workingBytes;
    const a = edit(first, 2), b = edit(other, 9), edited = edit(first, 7);
    restoreCadProjectEdits({ version: 1, sourcePdfSha256: 'sha256:'+'a'.repeat(64), edits: [a,b] });
    replaceCadPreviewEdit(owner, first, a, edited);
    replaceCadPreviewEdit(owner, first, edited, a);
    const state = useCadProjectEdits.getState();
    expect(state.edits).toEqual([b,a]); // Undo changes list order, not the persisted edits.
    expect(countProjectZipChanges(state.edits, state.zipCoverage, e => e.pathId, sameCadPathEdit)).toBe(0);
    const sameBytesNewBasis = new Uint8Array([10]);
    useSessionStore.setState({ workingBytes: sameBytesNewBasis });
    noteCadProjectZipHandoff(owner.generation, source, [a,b]);
    expect(useCadProjectEdits.getState().zipCoverage?.kind).toBe('opened');
    expect(captureCadProjectEdits(sameBytesNewBasis)).toBeUndefined();
  });
});
