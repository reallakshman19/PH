import { useMemo, useRef, useState } from 'react';
import { cadPathSha256, type CadPathEdit } from '@/core/cad-geometry/cadProjectCodec';
import { copyNativeGeometry, draftNativePath, materializeNativePath, modifyNativeControlPoint, nativePathId, type NativeControlPoint, type DraftKind, type NativePathData } from '@/core/engineering-canvas/nativePaths';
import type { Point2D, AffineMatrix2D } from '@/core/cad-geometry/types';
import { composePathTransform, transformNativePath, type PathTransformCommand } from '@/core/engineering-canvas/pathTransforms';
import { pathGeometryBounds } from '@/core/engineering-canvas/pathBounds';
import type { SourceScenePath } from '@/core/cad-geometry/sourceScene';
import {
  editsForCadPreview, executeCadEdit, stepCadEditHistory, sameCadPathEdit, useCadProjectEdits,
} from '@/core/cad-modeling/cadProjectEditsStore';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';

type Selection = { id:string; digest:string };
export type CadMoveSource = Selection & { before?:CadPathEdit; offset:{x:number;y:number} };
// Retain checked hashes when the same immutable source preview is closed and reopened.
const nativeCache=new WeakMap<NativePathData,SourceScenePath>();
function nativeShape(edit:CadPathEdit):SourceScenePath {
  const data=edit.native!;
  const existing=nativeCache.get(data);
  if(existing?.id===edit.pathId)return existing;
  const shape=materializeNativePath(edit.pathId,data);
  nativeCache.set(data,shape);
  return shape;
}
const previewHashes = new WeakMap<SourceScenePreview,ReadonlyMap<string,string>>();

export function useCadPathEditor(preview:SourceScenePreview) {
  const {scene,owner}=preview;
  const edits=useCadProjectEdits(s=>s.edits);
  const [selection,setSelection]=useState<Selection|null>(null);
  const [error,setError]=useState('');
  const [hashes,setHashes]=useState(()=>previewHashes.get(preview)??preview.verifiedPathHashes);
  const undo=useCadProjectEdits(s=>s.undo);
  const redo=useCadProjectEdits(s=>s.redo);
  const activeHistory=edits===editsForCadPreview(owner);
  const request=useRef(0);

  const latestById=useMemo(()=>new Map(
    (edits===editsForCadPreview(owner)?edits:[])
      .filter(edit=>edit.pageNumber===scene.pageNumber&&(edit.native||hashes.get(edit.pathId)===edit.pathSha256))
      .map(edit=>[edit.pathId,edit]),
  ),[edits,hashes,owner,scene.pageNumber]);
  const nativePaths=useMemo(()=>[...latestById.values()].filter(e=>e.native).sort((a,b)=>(a.nativeOrder??0)-(b.nativeOrder??0)||a.pathId.localeCompare(b.pathId)).map(nativeShape),[latestById]);
  const allPaths=useMemo(()=>[...scene.paths,...nativePaths],[scene.paths,nativePaths]);
  const paths=useMemo(()=>new Map(allPaths.map(path=>[path.id,path])),[allPaths]);
  const activeSelection=selection&&paths.has(selection.id)?selection:null;
  const current=activeSelection?latestById.get(activeSelection.id):undefined;

  function clearSelection(){
    request.current++;
    setSelection(null);setError('');
  }
  async function selectPath(path:SourceScenePath|null){
    clearSelection();
    if(!path)return;
    const local=latestById.get(path.id);
    if(local?.native){setSelection({id:path.id,digest:local.pathSha256});return;}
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
  function report(e:unknown){
    setError(e instanceof Error?e.message:'The CAD edit could not be applied.');
  }
  function write(base:Selection,before:CadPathEdit|undefined,x:number,y:number,hidden:boolean,transform?:AffineMatrix2D){
    const next=x||y||hidden||transform||before?.native
      ? {pageNumber:scene.pageNumber,pathId:base.id,pathSha256:base.digest,x,y,hidden,...(transform?{transform}:{}),...(before?.native?{native:before.native,nativeOrder:before.nativeOrder}:{})}
      : undefined;
    if(sameCadPathEdit(before,next)){setError('');return;}
    try{
      executeCadEdit(owner,{id:base.id,before,after:next});
      setError('');
    }catch(e){report(e);}
  }
  function update(x:number,y:number,hidden:boolean){
    if(activeSelection)write(activeSelection,current,x,y,hidden,current?.transform);
  }
  function captureMove():CadMoveSource|null {
    return activeSelection&&!current?.hidden
      ? {...activeSelection,before:current,offset:{x:current?.x??0,y:current?.y??0}}
      : null;
  }
  function commitMove(move:CadMoveSource,x:number,y:number){
    if(selection?.id!==move.id||selection?.digest!==move.digest)return;
    write(move,move.before,x,y,false,move.before?.transform);
  }
  function transform(command:PathTransformCommand){
    if(!activeSelection)return;
    const source=paths.get(activeSelection.id);
    if(!source)return;
    try{
      const shape=current?.transform?transformNativePath(source,current.transform):source;
      const box=pathGeometryBounds(shape);
      if(!box)return;
      const matrix=composePathTransform(current?.transform,
        {x:box.x+box.width/2,y:box.y+box.height/2},command);
      transformNativePath(source,matrix);
      write(activeSelection,current,current?.x??0,current?.y??0,current?.hidden??false,matrix);
    }catch(e){report(e);}
  }
  async function createNative(data:NativePathData,x=0,y=0){
    const id=nativePathId(scene.pageNumber);
    const shape=materializeNativePath(id,data);
    const digest=await cadPathSha256(shape);
    const nativeOrder=editsForCadPreview(owner).reduce((max,e)=>Math.max(max,e.nativeOrder??-1),-1)+1;
    const next:CadPathEdit={pageNumber:scene.pageNumber,pathId:id,pathSha256:digest,x,y,hidden:false,native:data,nativeOrder};
    executeCadEdit(owner,{id,after:next});
    setSelection({id,digest});setError('');
  }
  async function draw(kind:DraftKind,points:readonly Point2D[],layerName?:string){
    try{await createNative(draftNativePath(kind,points,layerName));}catch(e){report(e);}
  }
  async function copy(){
    if(!activeSelection)return;
    const source=paths.get(activeSelection.id);
    if(!source)return;
    try{
      const shape=current?.transform?transformNativePath(source,current.transform):source;
      await createNative(copyNativeGeometry(shape),(current?.x??0)+10,(current?.y??0)+10);
    }catch(e){report(e);}
  }
  function modifyPoint(handle:NativeControlPoint,next:Point2D){
    if(!activeSelection||!current?.native)return;
    try{
      const native=modifyNativeControlPoint(current.native,handle,next);
      const shape=materializeNativePath(current.pathId,native);
      if(current.transform)transformNativePath(shape,current.transform);
      executeCadEdit(owner,{id:activeSelection.id,before:current,after:{...current,native}});
      setError('');
    }catch(e){report(e);}
  }
  function remove(){
    if(!activeSelection)return;
    if(current?.native){
      try{executeCadEdit(owner,{id:activeSelection.id,before:current});clearSelection();}
      catch(e){report(e);}
    }else{write(activeSelection,current,current?.x??0,current?.y??0,true,current?.transform);clearSelection();}
  }
  function step(direction:'undo'|'redo'){
    try{stepCadEditHistory(owner,direction);setError('');}
    catch(e){report(e);}
  }
  return {
    selected:activeSelection?.id??null, current, latestById, nativePaths, draw, copy, remove, modifyPoint, error, report, clearSelection, selectPath, captureMove, commitMove,
    pickEdited:(id:string)=>selectPath(latestById.has(id)?paths.get(id)??null:null),
    move:(x:number,y:number)=>update(x,y,current?.hidden??false),
    nudge:(dx:number,dy:number)=>update((current?.x??0)+dx,(current?.y??0)+dy,current?.hidden??false),
    toggleHidden:()=>update(current?.x??0,current?.y??0,!current?.hidden),
    reset:()=>{if(activeSelection)write(activeSelection,current,0,0,false);}, transform,
    canUndo:activeHistory&&undo.length>0, canRedo:activeHistory&&redo.length>0,
    undo:()=>step('undo'), redo:()=>step('redo'),
  };
}
