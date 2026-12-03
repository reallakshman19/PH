import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureDocumentMutationOwner } from '@/core/session/mutationOwner';
import { useSessionStore } from '@/core/session/store';
import type { CadPathEdit } from '@/core/cad-geometry/cadProjectCodec';
import { editsForCadPreview, replaceCadPreviewEdit, restoreCadProjectEdits, useCadProjectEdits } from './cadProjectEditsStore';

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
