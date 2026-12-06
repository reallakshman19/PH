import { captureCadAppearance, matchesCadAppearance, planCadPaint, withCadPaint } from '@/core/engineering-canvas/pathAppearance';
import type { AppearanceSnapshot } from '@/core/appearance-tools/contracts';
import { useMatchProperties } from '@/core/appearance-tools/interactionState';
import { useAppearancePreferences } from '@/core/appearance-tools/preferences';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {CadEditBackend,CadEditIntent} from '@/core/engineering-canvas/cadEditBackend';
import { cadPathSha256, type CadPathEdit } from '@/core/cad-geometry/cadProjectCodec';
import type { CadContent } from '@/core/engineering-canvas/cadContent';
import { nativeContentPath, copyNativeGeometry, draftNativePath, materializeNativePath, modifyNativeControlPoint, nativePathId, type NativeControlPoint, type DraftKind, type NativePathData } from '@/core/engineering-canvas/nativePaths';
import { joinNativePolylines, offsetNativePath, chamferNativeLines, filletNativeLines } from '@/core/engineering-canvas/pathConstruction';
import { resizeLineEnd, splitNativePath, resizeLineToBoundary } from '@/core/engineering-canvas/pathOperations';
import type { Point2D, AffineMatrix2D } from '@/core/cad-geometry/types';
import { prepareIndependentObjectChanges, summarizeObjectWarnings } from '@/core/cad-geometry/objectOperations';
import { composePathTransform, transformNativePath, type PathTransformCommand } from '@/core/engineering-canvas/pathTransforms';
import { pathGeometryBounds } from '@/core/engineering-canvas/pathBounds';
import type { SourceScenePath } from '@/core/cad-geometry/sourceScene';
import {
  editsForCadPreview, executeCadEdit, executeCadTransaction, type CadEditCommand, stepCadEditHistory, useCadProjectEdits,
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

export function useCadPathEditor(preview:SourceScenePreview,backend?:CadEditBackend) {
  const {scene,owner}=preview;
  const legacyEdits=useCadProjectEdits(s=>s.edits);
  const edits=backend?.edits??legacyEdits;
  const getEdits=()=>backend?backend.getEdits():editsForCadPreview(owner);
  const execute=(commands:readonly CadEditCommand[],intent?:CadEditIntent)=>backend?backend.execute(commands,intent):executeCadTransaction(owner,commands);
  const writeOne=(command:CadEditCommand,intent?:CadEditIntent)=>backend?backend.execute([command],intent):executeCadEdit(owner,command);
  const initial=()=>{const selected=backend?.initialSelection??[];return selected.flatMap(id=>{const e=edits.find(e=>e.pathId===id&&e.native);return e?[{id,digest:e.pathSha256}]:[];});};
  const [selection,setSelection]=useState<Selection|null>(()=>initial()[0]??null);
  const [additional,setAdditional]=useState<Selection[]>(()=>initial().slice(1));
  const [error,setError]=useState('');
  const [hashes,setHashes]=useState(()=>previewHashes.get(preview)??preview.verifiedPathHashes);
  const undo=useCadProjectEdits(s=>s.undo);
  const redo=useCadProjectEdits(s=>s.redo);
  const activeHistory=backend?true:edits===editsForCadPreview(owner);
  const request=useRef(0);

  const latestById=useMemo(()=>new Map(
    (backend||edits===editsForCadPreview(owner)?edits:[])
      .filter(edit=>edit.pageNumber===scene.pageNumber&&(edit.native||hashes.get(edit.pathId)===edit.pathSha256))
      .map(edit=>[edit.pathId,edit]),
  ),[edits,hashes,owner,scene.pageNumber,backend]);
  const nativePaths=useMemo(()=>(backend||edits===editsForCadPreview(owner)?edits:[])
    .filter(e=>e.native&&e.pageNumber===scene.pageNumber)
    .sort((a,b)=>(a.nativeOrder??0)-(b.nativeOrder??0)||a.pathId.localeCompare(b.pathId)).map(nativeShape),[edits,owner,scene.pageNumber,backend]);
  const allPaths=useMemo(()=>[...scene.paths,...nativePaths],[scene.paths,nativePaths]);
  const paths=useMemo(()=>new Map(allPaths.map(path=>[path.id,path])),[allPaths]);
  const activeSelection=selection&&paths.has(selection.id)?selection:null;
  const current=activeSelection?latestById.get(activeSelection.id):undefined;
  const selections=activeSelection?[activeSelection,...additional.filter(s=>s.id!==activeSelection.id&&paths.has(s.id))]:[];
  const selectedIds=useMemo(()=>new Set(activeSelection?[activeSelection.id,...additional.filter(s=>s.id!==activeSelection.id&&paths.has(s.id)).map(s=>s.id)]:[]),[activeSelection,additional,paths]);

  const onSelection=backend?.onSelection;
  useEffect(()=>{onSelection?.([...selectedIds]);},[onSelection,selectedIds]);

  function clearSelection(){
    request.current++;
    setSelection(null);setAdditional([]);setError('');
  }
  async function selectPath(path:SourceScenePath|null,add=false){
    if(!add)clearSelection();else request.current++;
    if(!path)return;
    if(add&&selectedIds.has(path.id)){
      const rest=selections.filter(s=>s.id!==path.id);
      setSelection(rest[0]??null);setAdditional(rest.slice(1));return;
    }
    const accept=(next:Selection)=>{
      if(add&&activeSelection)setAdditional(old=>[...old.filter(s=>s.id!==next.id),next]);
      else{setSelection(next);setAdditional([]);}
    };
    const local=latestById.get(path.id);
    if(local?.native){accept({id:path.id,digest:local.pathSha256});return;}
    const token=request.current;
    try{
      const hash=hashes.get(path.id)??await cadPathSha256(path);
      if(request.current!==token)return;
      const saved=getEdits().find(edit=>edit.pathId===path.id);
      if(saved&&saved.pathSha256!==hash)throw new Error('A saved edit no longer matches this source path. It was not applied or overwritten.');
      const existing=previewHashes.get(preview)??preview.verifiedPathHashes;
      const verified=existing.get(path.id)===hash?existing:new Map(existing).set(path.id,hash);
      previewHashes.set(preview,verified);
      setHashes(verified);
      accept({id:path.id,digest:hash});
    }catch(e){
      if(request.current===token)setError(e instanceof Error?e.message:'The selected source path could not be verified.');
    }
  }
  function report(e:unknown){
    setError(e instanceof Error?e.message:'The CAD edit could not be applied.');
  }
  function makeEdit(base:Selection,before:CadPathEdit|undefined,x:number,y:number,hidden:boolean,transform?:AffineMatrix2D):CadEditCommand {
    const next=x||y||hidden||transform||before?.native||before?.appearance
      ? {pageNumber:scene.pageNumber,pathId:base.id,pathSha256:base.digest,x,y,hidden,...(transform?{transform}:{}),...(before?.native?{native:before.native,nativeOrder:before.nativeOrder}:{}),...(before?.appearance?{appearance:before.appearance}:{})}
      : undefined;
    return {id:base.id,before,after:next};
  }
  function write(base:Selection,before:CadPathEdit|undefined,x:number,y:number,hidden:boolean,transform?:AffineMatrix2D){
    try{
      writeOne(makeEdit(base,before,x,y,hidden,transform));
      setError('');
    }catch(e){report(e);}
  }
  function update(x:number,y:number,hidden:boolean){
    if(activeSelection)write(activeSelection,current,x,y,hidden,current?.transform);
  }
  function captureMove():CadMoveSource|null {
    return activeSelection&&selections.length===1&&!current?.hidden
      ? {...activeSelection,before:current,offset:{x:current?.x??0,y:current?.y??0}}
      : null;
  }
  function commitMove(move:CadMoveSource,x:number,y:number){
    if(selection?.id!==move.id||selection?.digest!==move.digest)return;
    write(move,move.before,x,y,false,move.before?.transform);
  }
  function transform(command:PathTransformCommand){
    if(!selections.length)return;
    try{
      const prepared=prepareIndependentObjectChanges(selections,s=>s.id,s=>{
        const source=paths.get(s.id);
        const before=latestById.get(s.id);
        if(!source||before?.hidden)throw Error('Geometry unavailable');
        const shape=before?.transform?transformNativePath(source,before.transform):source;
        const box=pathGeometryBounds(shape);
        if(!box||![box.x,box.y,box.width,box.height].every(Number.isFinite))throw Error('The selected geometry has no finite bounds.');
        const x=before?.x??0,y=before?.y??0;
        if(!Number.isFinite(x)||!Number.isFinite(y))throw Error('Placement is not finite');
        return {s,source,before,box,x,y};
      });
      const entries=prepared.changes;
      if(!entries.length){setError('No compatible geometry.'+summarizeObjectWarnings(prepared.warnings));return;}
      // Compute the common pivot from usable objects; unavailable targets remain untouched.
      let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
      for(const {box,x,y} of entries){minX=Math.min(minX,box.x+x);minY=Math.min(minY,box.y+y);
        maxX=Math.max(maxX,box.x+x+box.width);maxY=Math.max(maxY,box.y+y+box.height);}
      const pivot={x:minX+(maxX-minX)/2,y:minY+(maxY-minY)/2};
      const transformed=prepareIndependentObjectChanges(entries,e=>e.s.id,({s,source,before,x,y})=>{
        const matrix=composePathTransform(before?.transform,{x:pivot.x-x,y:pivot.y-y},command);
        transformNativePath(source,matrix);
        return makeEdit(s,before,x,y,before?.hidden??false,matrix);
      });
      if(transformed.changes.length)execute(transformed.changes);
      const warnings=[...prepared.warnings,...transformed.warnings];
      setError(warnings.length?'Transformed '+transformed.changes.length+' path(s).'+summarizeObjectWarnings(warnings):'');
    }catch(e){report(e);}
  }
  async function createNative(data:NativePathData,x=0,y=0,intent?:CadEditIntent){
    const id=nativePathId(scene.pageNumber);
    const shape=materializeNativePath(id,data);
    const digest=await cadPathSha256(shape);
    const nativeOrder=getEdits().reduce((max,e)=>Math.max(max,e.nativeOrder??-1),-1)+1;
    const next:CadPathEdit={pageNumber:scene.pageNumber,pathId:id,pathSha256:digest,x,y,hidden:false,native:data,nativeOrder};
    writeOne({id,after:next},intent);
    setSelection({id,digest});setAdditional([]);setError('');
  }
  async function importContent(items:readonly CadContent[]){
    try{
      const existing=getEdits();
      const sourceKey=(content:CadContent)=>content.source?JSON.stringify([content.source.documentFingerprint,content.source.pageNumber,content.source.targetId,content.source.kind]):undefined;
      const keys=new Set(existing.flatMap(e=>e.native?.content?[sourceKey(e.native.content)]:[]).filter(Boolean));
      const commands:CadEditCommand[]=[];
      for(const content of items){
        const key=sourceKey(content);
        if(key&&keys.has(key))continue;
        const native=nativeContentPath(content),id=nativePathId(scene.pageNumber);
        const digest=await cadPathSha256(materializeNativePath(id,native));
        commands.push({id,after:{pageNumber:scene.pageNumber,pathId:id,pathSha256:digest,x:0,y:0,hidden:false,native,nativeOrder:0}});
        if(key)keys.add(key);
      }
      if(getEdits()!==existing)throw Error('Drawing changed during import; repeat the import.');
      if(!commands.length){setError('No new content in this region.');return;}
      let order=existing.reduce((max,e)=>Math.max(max,e.nativeOrder??-1),-1)+1;
      const ordered=commands.map(c=>({...c,after:{...c.after!,nativeOrder:order++}}));
      execute(ordered);
      const first=ordered[0].after;setSelection({id:first.pathId,digest:first.pathSha256});setAdditional([]);setError('');
    }catch(e){report(e);}
  }
  function editContentText(text:string,cellId?:string){
    if(!current?.native?.content||selections.length!==1)return;
    try{
      const content=current.native.content;
      const next=content.kind==='text'?{...content,text}:content.kind==='table'&&cellId
        ?{...content,cells:content.cells.map(c=>c.id===cellId?{...c,text}:c)}:content;
      const native=nativeContentPath(next,current.native.layerName);
      materializeNativePath(current.pathId,native);
      writeOne({id:current.pathId,before:current,after:{...current,native}});
      setError('');
    }catch(e){report(e);}
  }
  async function draw(kind:DraftKind,points:readonly Point2D[],layerName?:string){
    try{await createNative(draftNativePath(kind,points,layerName));}catch(e){report(e);}
  }
  async function copy(){
    if(!activeSelection)return;
    const source=paths.get(activeSelection.id);
    if(!source)return;
    try{
      const painted=withCadPaint(source,current?.appearance);
      const shape=current?.transform?transformNativePath(painted,current.transform):painted;
      await createNative(copyNativeGeometry(shape),(current?.x??0)+10,(current?.y??0)+10,{kind:'copy',sources:[activeSelection.id]});
    }catch(e){report(e);}
  }
  function modifyPoint(handle:NativeControlPoint,next:Point2D,expected=current){
    if(!activeSelection||!expected?.native||expected.pathId!==activeSelection.id)return;
    try{
      const native=modifyNativeControlPoint(expected.native,handle,next);
      const shape=materializeNativePath(expected.pathId,native);
      if(expected.transform)transformNativePath(shape,expected.transform);
      writeOne({id:activeSelection.id,before:expected,after:{...expected,native}});
      setError('');
    }catch(e){report(e);}
  }
  function resizeEnd(end:'start'|'end',distance:number){
    if(!activeSelection||!current?.native||selections.length!==1)return;
    try{
      // User enters page-space distance; convert to local units after scaling.
      const scale=current.transform?Math.hypot(current.transform[0],current.transform[1]):1;
      const native=resizeLineEnd(current.native,end,distance/scale);
      const shape=materializeNativePath(current.pathId,native);
      if(current.transform)transformNativePath(shape,current.transform);
      writeOne({id:current.pathId,before:current,after:{...current,native}});
      setError('');
    }catch(e){report(e);}
  }
  async function split(t:number){
    if(!activeSelection||!current?.native||selections.length!==1)return;
    const before=current;
    try{
      const [left,right]=splitNativePath(before.native!,t);
      const id=nativePathId(scene.pageNumber);
      const a=materializeNativePath(before.pathId,left),b=materializeNativePath(id,right);
      if(before.transform){transformNativePath(a,before.transform);transformNativePath(b,before.transform);}
      const digest=await cadPathSha256(b);
      const order=getEdits().reduce((max,e)=>Math.max(max,e.nativeOrder??-1),-1)+1;
      execute([
        {id:before.pathId,before,after:{...before,native:left}},
        {id,after:{...before,pathId:id,pathSha256:digest,native:right,nativeOrder:order}},
      ],{kind:'split',sources:[before.pathId]});
      setError('');
    }catch(e){report(e);}
  }
  function worldNative(edit:CadPathEdit):NativePathData{
    const source=materializeNativePath(edit.pathId,edit.native!);
    const shape=edit.transform?transformNativePath(source,edit.transform):source;
    return copyNativeGeometry(transformNativePath(shape,[1,0,0,1,edit.x,edit.y]));
  }
  const constructionSelection=selections.map(s=>latestById.get(s.id));
  const canConstruct=constructionSelection.length>0&&constructionSelection.every(e=>e?.native&&!e.native.content&&!e.hidden);
  async function construct(kind:'join'|'offset'|'fillet'|'chamfer',distance=0){
    try{
      if(!canConstruct||constructionSelection.length!==(kind==='offset'?1:2))
        throw Error('Select the required number of visible native paths.');
      const entries=constructionSelection as CadPathEdit[];
      const a=worldNative(entries[0]);
      const b=entries[1]?worldNative(entries[1]):undefined;
      const replacement=(before:CadPathEdit,native:NativePathData):CadEditCommand=>{
        materializeNativePath(before.pathId,native);
        const after={...before,native,x:0,y:0};
        delete after.transform;
        return {id:before.pathId,before,after};
      };
      if(kind==='join'){
        const native=joinNativePolylines(a,b!);
        execute([replacement(entries[0],native),{id:entries[1].pathId,before:entries[1]}],{kind:'join',sources:entries.map(e=>e.pathId)});
        setSelection({id:entries[0].pathId,digest:entries[0].pathSha256});setAdditional([]);
      }else{
        const result=kind==='offset'?[offsetNativePath(a,distance)]:
          kind==='fillet'?filletNativeLines(a,b!,distance):chamferNativeLines(a,b!,distance);
        const native=result[result.length-1],id=nativePathId(scene.pageNumber);
        const digest=await cadPathSha256(materializeNativePath(id,native));
        const order=getEdits().reduce((max,e)=>Math.max(max,e.nativeOrder??-1),-1)+1;
        const after:CadPathEdit={pageNumber:scene.pageNumber,pathId:id,pathSha256:digest,x:0,y:0,hidden:false,native,nativeOrder:order};
        // A copy-style offset preserves its input; ensure it has not changed during hashing.
        if(kind==='offset'){
          const current=getEdits().find(e=>e.pathId===entries[0].pathId);
          if(current!==entries[0])throw Error('The selected path changed during the operation.');
          writeOne({id,after},{kind:'offset',sources:[entries[0].pathId]});
        }else{
          execute([replacement(entries[0],result[0]),replacement(entries[1],result[1]),{id,after}],{kind,sources:entries.map(e=>e.pathId)});
        }
        setSelection({id,digest});setAdditional([]);
      }
      setError('');
    }catch(e){report(e);}
  }
  function resizeBoundary(mode:'trim'|'extend',end:'start'|'end'){
    try{
      if(!canConstruct||constructionSelection.length!==2)throw Error('Select the native target line first, then Shift-click the boundary.');
      const [target,boundary]=constructionSelection as CadPathEdit[];
      const native=resizeLineToBoundary(worldNative(target),worldNative(boundary),end,mode);
      materializeNativePath(target.pathId,native);
      const after={...target,native,x:0,y:0};
      delete after.transform;
      writeOne({id:target.pathId,before:target,after});
      setAdditional([]);setError('');
    }catch(e){report(e);}
  }
  function runBatch(build:(s:Selection,before:CadPathEdit|undefined)=>CadEditCommand){
    try{execute(selections.map(s=>build(s,latestById.get(s.id))));setError('');}
    catch(e){report(e);}
  }
  function nudge(dx:number,dy:number){
    runBatch((s,b)=>makeEdit(s,b,(b?.x??0)+dx,(b?.y??0)+dy,b?.hidden??false,b?.transform));
  }
  function toggleHidden(){
    const hidden=!selections.every(s=>latestById.get(s.id)?.hidden);
    runBatch((s,b)=>makeEdit(s,b,b?.x??0,b?.y??0,hidden,b?.transform));
  }
  function remove(){
    if(!selections.length)return;
    try{
      execute(selections.map(s=>{
        const before=latestById.get(s.id);
        return before?.native?{id:s.id,before}:makeEdit(s,before,before?.x??0,before?.y??0,true,before?.transform);
      }));
      clearSelection();
    }catch(e){report(e);}
  }
  function effectivePath(id:string) {
    const path=paths.get(id), edit=latestById.get(id);
    if (!path || edit?.hidden) return;
    const painted=withCadPaint(path,edit?.appearance);
    return edit?.transform?transformNativePath(painted,edit.transform):painted;
  }
  const activePath=activeSelection?effectivePath(activeSelection.id):undefined;
  const activeAppearance=activePath?captureCadAppearance(activePath):undefined;
  function copyAppearance(){
    if(!activeAppearance){setError('Select a painted vector path.');return;}
    useMatchProperties.setState({clipboard:activeAppearance});setError('Path appearance copied.');
  }
  function applyAppearance(source:AppearanceSnapshot|undefined,excludeSource=false){
    if(!source||!selections.length)return;
    try{
      const fields=useAppearancePreferences.getState().matchFields;
      let projectedRoutes=0;
      const prepared=prepareIndependentObjectChanges(selections,s=>s.id,(s):CadEditCommand|undefined=>{
        if(excludeSource&&s.id===activeSelection?.id)return;
        const before=latestById.get(s.id),path=paths.get(s.id);
        if(!path||before?.hidden||path.content)return;
        if(backend?.isProjectedRoute?.(s.id)){projectedRoutes++;return;}
        const base=withCadPaint(path,before?.appearance);
        const scale=before?.transform?Math.hypot(before.transform[0],before.transform[1]):1;
        const paint=planCadPaint(source,base,fields,scale);
        if(!Object.keys(paint).length)return;
        const after:CadPathEdit=before?{...before}:{pageNumber:scene.pageNumber,pathId:s.id,pathSha256:s.digest,x:0,y:0,hidden:false};
        if(after.native){after.native={...after.native,...paint};materializeNativePath(after.pathId,after.native);}
        else after.appearance={...after.appearance,...paint};
        return {id:s.id,before,after};
      });
      if(prepared.changes.length)execute(prepared.changes);
      const applied=prepared.changes.length?'Appearance applied to '+prepared.changes.length+' path(s).':'No compatible changes.';
      setError(applied+(projectedRoutes?' Engineering route styles were left unchanged.':'')+summarizeObjectWarnings(prepared.warnings));
    }catch(e){report(e);}
  }
  async function selectSimilarAppearance(){
    if(!activeAppearance)return;
    const settings=useAppearancePreferences.getState(), token=++request.current;
    try{
      const found:Selection[]=[];
      const verified=new Map(previewHashes.get(preview)??preview.verifiedPathHashes);
      for(const path of allPaths){
        const rendered=effectivePath(path.id);if(!rendered||!matchesCadAppearance(activeAppearance,rendered,settings.criteria,settings.sameType))continue;
        const local=latestById.get(path.id),digest=local?.native?local.pathSha256:verified.get(path.id)??await cadPathSha256(path);
        if(request.current!==token)return;
        if(local&&local.pathSha256!==digest)continue;
        verified.set(path.id,digest);found.push({id:path.id,digest});
      }
      if(request.current!==token)return;
      previewHashes.set(preview,verified);setHashes(verified);
      setSelection(found[0]??null);setAdditional(found.slice(1));setError(`Selected ${found.length} similar path(s).`);
    }catch(e){report(e);}
  }
  function step(direction:'undo'|'redo'){
    try{if(backend)backend.step(direction);else stepCadEditHistory(owner,direction);setError('');}
    catch(e){report(e);}
  }
  return {
    selected:activeSelection?.id??null, activeAppearance, copyAppearance, applyAppearance, selectSimilarAppearance, selectedIds, current, latestById, nativePaths, draw, importContent, editContentText, copy, remove, modifyPoint, resizeEnd, split, canConstruct, construct, resizeBoundary, error, report, clearSelection, selectPath, captureMove, commitMove,
    pickEdited:(id:string)=>selectPath(latestById.has(id)?paths.get(id)??null:null),
    move:(x:number,y:number)=>update(x,y,current?.hidden??false),
    nudge, toggleHidden,
    reset:()=>runBatch((s,b)=>{const command=makeEdit(s,b,0,0,false);if(command.after&&!command.after.native)return {id:s.id,before:b};return command;}), transform,
    canUndo:backend?backend.canUndo:activeHistory&&undo.length>0, canRedo:backend?backend.canRedo:activeHistory&&redo.length>0,
    undo:()=>step('undo'), redo:()=>step('redo'),
  };
}
