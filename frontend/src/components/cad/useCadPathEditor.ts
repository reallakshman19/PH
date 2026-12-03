import { useMemo, useRef, useState } from 'react';
import { cadPathSha256, type CadPathEdit } from '@/core/cad-geometry/cadProjectCodec';
import type { SourceScenePath } from '@/core/cad-geometry/sourceScene';
import {
  editsForCadPreview, replaceCadPreviewEdit, sameCadPathEdit, useCadProjectEdits,
} from '@/core/cad-modeling/cadProjectEditsStore';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';

type Selection = { id:string; digest:string };
export type CadMoveSource = Selection & { before?:CadPathEdit; offset:{x:number;y:number} };
type EditCommand = { id:string; before?:CadPathEdit; after?:CadPathEdit };
type History = { undo:EditCommand[]; redo:EditCommand[] };
const emptyHistory:History = {undo:[],redo:[]};
const previewHistory = new WeakMap<SourceScenePreview,History>();
// Retain checked hashes when the same immutable source preview is closed and reopened.
const previewHashes = new WeakMap<SourceScenePreview,ReadonlyMap<string,string>>();
const MAX_HISTORY=64;

export function useCadPathEditor(preview:SourceScenePreview) {
  const {scene,owner}=preview;
  const edits=useCadProjectEdits(s=>s.edits);
  const [selection,setSelection]=useState<Selection|null>(null);
  const [error,setError]=useState('');
  const [hashes,setHashes]=useState(()=>previewHashes.get(preview)??preview.verifiedPathHashes);
  const [history,setHistory]=useState(()=>previewHistory.get(preview)??emptyHistory);
  const request=useRef(0);
  const paths=useMemo(()=>new Map(scene.paths.map(path=>[path.id,path])),[scene.paths]);
  const latestById=useMemo(()=>new Map(
    (edits===editsForCadPreview(owner)?edits:[])
      .filter(edit=>edit.pageNumber===scene.pageNumber&&hashes.get(edit.pathId)===edit.pathSha256)
      .map(edit=>[edit.pathId,edit]),
  ),[edits,hashes,owner,scene.pageNumber]);
  const current=selection?latestById.get(selection.id):undefined;

  function clearSelection(){
    request.current++;
    setSelection(null);setError('');
  }
  async function selectPath(path:SourceScenePath|null){
    clearSelection();
    if(!path)return;
    const token=request.current;
    try{
      const hash=hashes.get(path.id)??await cadPathSha256(path);
      if(request.current!==token)return;
      const saved=editsForCadPreview(owner).find(edit=>edit.pathId===path.id);
      if(saved&&saved.pathSha256!==hash)throw new Error('A saved edit no longer matches this source path. It was not applied or overwritten.');
      const existing=previewHashes.get(preview)??preview.verifiedPathHashes;
      const verified=existing.get(path.id)===hash?existing:new Map(existing).set(path.id,hash);
      previewHashes.set(preview,verified);
      setHashes(verified);
      setSelection({id:path.id,digest:hash});
    }catch(e){
      if(request.current===token)setError(e instanceof Error?e.message:'The selected source path could not be verified.');
    }
  }
  function saveHistory(next:History){
    previewHistory.set(preview,next);setHistory(next);
  }
  function report(e:unknown){
    setError(e instanceof Error?e.message:'The CAD edit could not be applied.');
  }
  function write(base:Selection,before:CadPathEdit|undefined,x:number,y:number,hidden:boolean){
    const next=x||y||hidden
      ? {pageNumber:scene.pageNumber,pathId:base.id,pathSha256:base.digest,x,y,hidden}
      : undefined;
    if(sameCadPathEdit(before,next)){setError('');return;}
    try{
      replaceCadPreviewEdit(owner,base.id,before,next);
      saveHistory({undo:[...history.undo.slice(1-MAX_HISTORY),{id:base.id,before,after:next}],redo:[]});
      setError('');
    }catch(e){report(e);}
  }
  function update(x:number,y:number,hidden:boolean){
    if(selection)write(selection,current,x,y,hidden);
  }
  function captureMove():CadMoveSource|null {
    return selection&&!current?.hidden
      ? {...selection,before:current,offset:{x:current?.x??0,y:current?.y??0}}
      : null;
  }
  function commitMove(move:CadMoveSource,x:number,y:number){
    if(selection?.id!==move.id||selection?.digest!==move.digest)return;
    write(move,move.before,x,y,false);
  }
  function step(direction:'undo'|'redo'){
    const item=history[direction].at(-1);
    if(!item)return;
    try{
      const undo=direction==='undo';
      replaceCadPreviewEdit(owner,item.id,undo?item.after:item.before,undo?item.before:item.after);
      saveHistory(undo
        ? {undo:history.undo.slice(0,-1),redo:[...history.redo,item]}
        : {undo:[...history.undo,item],redo:history.redo.slice(0,-1)});
      setError('');
    }catch(e){report(e);}
  }
  return {
    selected:selection?.id??null, current, latestById, error, report, clearSelection, selectPath, captureMove, commitMove,
    pickEdited:(id:string)=>selectPath(latestById.has(id)?paths.get(id)??null:null),
    move:(x:number,y:number)=>update(x,y,current?.hidden??false),
    nudge:(dx:number,dy:number)=>update((current?.x??0)+dx,(current?.y??0)+dy,current?.hidden??false),
    toggleHidden:()=>update(current?.x??0,current?.y??0,!current?.hidden),
    reset:()=>update(0,0,false), canUndo:history.undo.length>0, canRedo:history.redo.length>0,
    undo:()=>step('undo'), redo:()=>step('redo'),
  };
}
