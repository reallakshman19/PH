import { useMatchProperties } from '@/core/appearance-tools/interactionState';
import { loadAppearancePreferences, saveAppearancePreset, useAppearancePreferences } from '@/core/appearance-tools/preferences';
import { useEffect, useId, useMemo, useState } from 'react';
import { CAD_NUDGE_STEPS, type CadMoveAxis, type CadNudgeStep } from '@/core/cad-geometry/cadPathDrag';
import { MAX_OFFSET_PT } from '@/core/cad-geometry/cadProjectCodec';
import { canSplitPath, isSimpleLine } from '@/core/engineering-canvas/pathOperations';
import { nativeControlPoints, type NativePathData } from '@/core/engineering-canvas/nativePaths';
import type { useCadPathEditor } from './useCadPathEditor';

type Editor = ReturnType<typeof useCadPathEditor>;
const button='rounded border px-1.5 py-1 disabled:opacity-40';
const field='w-20 rounded border px-1 py-0.5';
const editGroups=[
  ['position','Position'],
  ['geometry','Geometry'],
  ['appearance','Appearance'],
  ['content','Content'],
] as const;
type EditGroup=typeof editGroups[number][0];

function parseOffset(value:string):number {
  const text=value.trim(),n=Number(text);
  if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)||!Number.isFinite(n)||Math.abs(n)>MAX_OFFSET_PT){
    throw new Error(`Enter an X and Y offset between −${MAX_OFFSET_PT} and ${MAX_OFFSET_PT} PDF points.`);
  }
  return n;
}

function OffsetForm({editor,onEditAction}:{editor:Editor;onEditAction:()=>void}){
  const [x,setX]=useState(String(editor.current?.x??0));
  const [y,setY]=useState(String(editor.current?.y??0));
  return <form className="flex flex-wrap items-center gap-1.5" onSubmit={event=>{
    event.preventDefault();onEditAction();
    try{editor.move(parseOffset(x),parseOffset(y));}catch(e){editor.report(e);}
  }}>
    <label>X (pt) <input aria-label="CAD X offset in PDF points" className={field} inputMode="decimal" value={x} onChange={e=>setX(e.currentTarget.value)} /></label>
    <label>Y (pt) <input aria-label="CAD Y offset in PDF points" className={field} inputMode="decimal" value={y} onChange={e=>setY(e.currentTarget.value)} /></label>
    <button className={button} type="submit">Apply offsets</button>
    <span title="X increases right; Y increases down">Right / down are positive.</span>
  </form>;
}

function TransformForm({editor,onEditAction}:{editor:Editor;onEditAction:()=>void}){
  const [degrees,setDegrees]=useState('90');
  const [factor,setFactor]=useState('1.5');
  return <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Transform CAD path">
    <label>Angle (°) <input className={field} type="number" aria-label="CAD rotation angle" value={degrees} onChange={e=>setDegrees(e.currentTarget.value)}/></label>
    <button type="button" className={button} onClick={()=>{onEditAction();editor.transform({type:'rotate',degrees:degrees.trim()?Number(degrees):NaN});}}>Rotate</button>
    <label>Scale <input className={field} type="number" min="0" step="any" aria-label="CAD scale factor" value={factor} onChange={e=>setFactor(e.currentTarget.value)}/></label>
    <button type="button" className={button} onClick={()=>{onEditAction();editor.transform({type:'scale',factor:Number(factor)});}}>Scale</button>
    <button type="button" className={button} onClick={()=>{onEditAction();editor.transform({type:'mirror',axis:'x'});}}>Mirror X</button>
    <button type="button" className={button} onClick={()=>{onEditAction();editor.transform({type:'mirror',axis:'y'});}}>Mirror Y</button>
    <span title="Transform about the center of the current geometry">About selection center</span>
  </div>;
}

function ControlPointForm({editor,data,onEditAction}:{editor:Editor;data:NativePathData;onEditAction:()=>void}){
  const handles=nativeControlPoints(data);
  const [index,setIndex]=useState(0);
  const handle=handles[index]??handles[0];
  const [coords,setCoords]=useState<{x:string;y:string}|null>(null);
  if(!handle)return null;
  const x=coords?.x??String(handle.point.x),y=coords?.y??String(handle.point.y);
  return <form className="flex flex-wrap items-center gap-1.5" onSubmit={e=>{
    e.preventDefault();onEditAction();
    const next={x:Number(x),y:Number(y)};
    if(!x.trim()||!y.trim()||!Number.isFinite(next.x)||!Number.isFinite(next.y)){
      editor.report(new Error('Enter finite point coordinates.'));return;
    }
    editor.modifyPoint(handle,next);setCoords(null);
  }}>
    <label>Vertex / control <select className="rounded border" aria-label="CAD control point" value={index}
      onChange={e=>{setIndex(Number(e.currentTarget.value));setCoords(null);}}>
      {handles.map((p,i)=><option key={i} value={i}>{p.subpath+1}.{p.operation+1} · {p.slot}</option>)}
    </select></label>
    <label>Local X <input className={field} aria-label="Control point local X" value={x}
      onChange={e=>setCoords({x:e.currentTarget.value,y})}/></label>
    <label>Local Y <input className={field} aria-label="Control point local Y" value={y}
      onChange={e=>setCoords({x,y:e.currentTarget.value})}/></label>
    <button className={button} type="submit">Apply point</button>
    {data.analytic&&<span>Editing a control point converts the analytic curve to a free Bézier path.</span>}
  </form>;
}

function PathOperationsForm({editor,data,onEditAction}:{editor:Editor;data:NativePathData;onEditAction:()=>void}){
  const [end,setEnd]=useState<'start'|'end'>('end');
  const [distance,setDistance]=useState('10');
  const [fraction,setFraction]=useState('0.5');
  const line=isSimpleLine(data),splittable=canSplitPath(data);
  if(!line&&!splittable)return null;
  const resize=(sign:number)=>{
    onEditAction();
    const value=Number(distance);
    if(!distance.trim()||!(value>0&&Number.isFinite(value))){editor.report(new Error('Enter a positive distance.'));return;}
    editor.resizeEnd(end,sign*value);
  };
  return <div role="group" aria-label="Native path operations" className="flex flex-wrap items-center gap-1.5">
    {line&&<>
      <label>Endpoint <select className="rounded border" value={end} onChange={e=>setEnd(e.currentTarget.value==='start'?'start':'end')}>
        <option value="start">Start</option><option value="end">End</option>
      </select></label>
      <label>Distance (pt) <input className={field} type="number" min="0" step="any" value={distance} onChange={e=>setDistance(e.currentTarget.value)}/></label>
      <button type="button" className={button} onClick={()=>resize(-1)}>Trim</button>
      <button type="button" className={button} onClick={()=>resize(1)}>Extend</button>
    </>}
    {splittable&&<>
      <label>Split fraction <input aria-label="Split parameter" className={field} type="number" min="0" max="1" step="any" value={fraction}
        onChange={e=>setFraction(e.currentTarget.value)}/></label>
      <button type="button" className={button} onClick={()=>{onEditAction();void editor.split(Number(fraction));}}>Split</button>
      <span>0–1 along path parameter</span>
    </>}
  </div>;
}

function ConstructionControls({editor,onEditAction}:{editor:Editor;onEditAction:()=>void}){
  const [distance,setDistance]=useState('5');
  const [boundaryEnd,setBoundaryEnd]=useState<'start'|'end'>('end');
  const count=editor.selectedIds.size;
  if(!editor.canConstruct||(count!==1&&count!==2))return null;
  const perform=(kind:'join'|'offset'|'fillet'|'chamfer')=>{
    onEditAction();
    if(kind==='join'){void editor.construct(kind);return;}
    const value=Number(distance);
    if(!distance.trim()||!Number.isFinite(value)||(kind==='offset'?value===0:value<=0)){
      editor.report(new Error(kind==='offset'?'Enter a nonzero signed offset.':'Enter a positive distance or radius.'));return;
    }
    void editor.construct(kind,value);
  };
  return <div role="group" aria-label="CAD construction operations" className="flex flex-wrap items-center gap-1.5">
    <label>{count===1?'Signed offset (pt)':'Radius / setback (pt)'} <input className={field} aria-label="CAD construction distance"
      type="number" step="any" value={distance} onChange={e=>setDistance(e.currentTarget.value)}/></label>
    {count===1?<><button type="button" className={button} onClick={()=>perform('offset')}>Offset copy</button>
      <span>Lines, polylines and circular arcs; positive uses the left normal.</span></>:<>
      <button type="button" className={button} onClick={()=>perform('join')}>Join</button>
      <button type="button" className={button} onClick={()=>perform('fillet')}>Fillet</button>
      <button type="button" className={button} onClick={()=>perform('chamfer')}>Chamfer</button>
      <span>Matching solid paths; join at shared ends, fillet/chamfer two lines.</span>
      <label>Target endpoint <select aria-label="Boundary target endpoint" className="rounded border" value={boundaryEnd} onChange={e=>setBoundaryEnd(e.currentTarget.value==='start'?'start':'end')}><option value="start">Start</option><option value="end">End</option></select></label>
      <button type="button" className={button} onClick={()=>{onEditAction();editor.resizeBoundary('trim',boundaryEnd);}}>Trim to boundary</button>
      <button type="button" className={button} onClick={()=>{onEditAction();editor.resizeBoundary('extend',boundaryEnd);}}>Extend to boundary</button>
      <span>Select target line first, then boundary path.</span>
    </>}
  </div>;
}

function ContentEditForm({editor,onEditAction}:{editor:Editor;onEditAction:()=>void}){
  const content=editor.current?.native?.content;
  const [cellId,setCellId]=useState('');
  const [draft,setDraft]=useState<string|null>(null);
  if(!content||content.kind==='image')return null;
  const cell=content.kind==='table'?(content.cells.find(c=>c.id===cellId)??content.cells[0]):undefined;
  const value=draft??(content.kind==='text'?content.text:cell?.text??'');
  return <form className="flex flex-wrap items-center gap-1.5" onSubmit={e=>{e.preventDefault();onEditAction();editor.editContentText(value,cell?.id);setDraft(null);}}>
    {content.kind==='table'&&<label>Cell <select value={cell?.id??''} onChange={e=>{setCellId(e.currentTarget.value);setDraft(null);}}>
      {content.cells.map((c,i)=><option key={c.id} value={c.id}>{i+1} · {c.text.slice(0,24)}</option>)}
    </select></label>}
    <label>{content.kind==='table'?'Cell text':'Text'} <textarea className="rounded border px-1" value={value} onChange={e=>setDraft(e.currentTarget.value)}/></label>
    <button className={button} type="submit">Apply content</button>
    <span>Editable reconstruction; original PDF is unchanged.</span>
  </form>;
}
export function CadPathEditControls({editor,onEditAction,moveArmed,onToggleMove,axis,onAxisChange,nudgeStep,onNudgeStepChange,snapMove,onSnapMoveChange}:{
  editor:Editor;onEditAction:()=>void;moveArmed:boolean;onToggleMove:()=>void;
  axis:CadMoveAxis;onAxisChange:(axis:CadMoveAxis)=>void;
  nudgeStep:CadNudgeStep;onNudgeStepChange:(step:CadNudgeStep)=>void;
  snapMove:boolean;onSnapMoveChange:(snap:boolean)=>void;
}){
  const {selected,current,latestById,selectedIds}=editor;
  const multiple=selectedIds.size>1;
  const groupsId=useId();
  const [group,setGroup]=useState<EditGroup>('position');
  const content=current?.native?.content;
  const canEditContent=!multiple&&!!content&&content.kind!=='image';
  const activeGroup=group==='content'&&!canEditContent?'position':group;
  const clipboard=useMatchProperties(s=>s.clipboard);
  const presets=useAppearancePreferences(s=>s.presets);
  const [presetId,setPresetId]=useState('');
  const [presetName,setPresetName]=useState('');
  useEffect(()=>{void loadAppearancePreferences();},[]);
  const [entityFilter,setEntityFilter]=useState('');
  const [entityPage,setEntityPage]=useState(0);
  const matching=useMemo(()=>{
    const needle=entityFilter.trim().toLowerCase();
    return [...latestById.values()].filter(e=>!needle||e.pathId.toLowerCase().includes(needle)||e.native?.layerName?.toLowerCase().includes(needle));
  },[latestById,entityFilter]);
  const pageSize=200,page=Math.min(entityPage,Math.max(0,Math.ceil(matching.length/pageSize)-1));
  const options=matching.slice(page*pageSize,(page+1)*pageSize);
  const selectedEdit=selected?latestById.get(selected):undefined;
  if(selectedEdit&&!options.some(e=>e.pathId===selectedEdit.pathId))options.unshift(selectedEdit);
  return <section aria-label="CAD path editing" className="space-y-1.5 rounded border border-slate-300 p-1.5 dark:border-slate-700">
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" className={button} disabled={!editor.canUndo} onClick={()=>{onEditAction();editor.undo();}}>Undo preview edit</button>
      <button type="button" className={button} disabled={!editor.canRedo} onClick={()=>{onEditAction();editor.redo();}}>Redo preview edit</button>
      {latestById.size>0&&<>
        {latestById.size>pageSize&&<input className={field} aria-label="Find edited entity" placeholder="ID / layer" value={entityFilter}
          onChange={e=>{setEntityFilter(e.currentTarget.value);setEntityPage(0);}}/>}
        <label>Edited paths <select aria-label="Edited CAD paths" className="max-w-44 rounded border" value={selected&&latestById.has(selected)?selected:''}
          onChange={event=>{onEditAction();void editor.pickEdited(event.currentTarget.value);}}>
          <option value="">Choose a path</option>
          {options.map(e=><option key={e.pathId} value={e.pathId}>{e.pathId}{e.hidden?' · hidden':''}</option>)}
        </select></label>
        {matching.length>pageSize&&<>
          <button type="button" className={button} disabled={page===0} onClick={()=>setEntityPage(page-1)}>Previous</button>
          <span>{page*pageSize+1}–{Math.min(matching.length,(page+1)*pageSize)} / {matching.length}</span>
          <button type="button" className={button} disabled={(page+1)*pageSize>=matching.length} onClick={()=>setEntityPage(page+1)}>Next</button>
        </>}
      </>}
    </div>
    {!selected?<p>Select a path; Shift/Ctrl-click adds or removes a path.</p>:<>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
        <span data-testid="source-cad-selected">Selected: {multiple?`${selectedIds.size} paths`:selected}</span>
        {current?.hidden&&<span role="status">Hidden</span>}
      </div>
      <div role="group" aria-label="Selected path tools" className="flex flex-wrap gap-1">
        {editGroups.filter(([id])=>id!=='content'||canEditContent).map(([id,label])=><button key={id}
          type="button" className={button+' aria-pressed:bg-sky-100 aria-pressed:text-slate-900'}
          aria-pressed={activeGroup===id} aria-controls={groupsId+'-'+id}
          onClick={()=>{if(moveArmed&&id!==activeGroup)onEditAction();setGroup(id);}}>{label}</button>)}
      </div>
      <div id={groupsId+'-position'} hidden={activeGroup!=='position'} className="space-y-1.5 border-t pt-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={button+' aria-pressed:bg-sky-100 aria-pressed:text-slate-900'}
          aria-pressed={moveArmed} disabled={current?.hidden||multiple} onClick={onToggleMove}>Move path</button>
        {moveArmed&&<span role="status">Drag the selected path. Esc cancels.</span>}
        <button type="button" className={button} onClick={()=>{onEditAction();editor.toggleHidden();}}>{multiple?'Toggle selection visibility':current?.hidden?'Restore visibility':'Hide path'}</button>
        <button type="button" className={button} disabled={!current&&!multiple} onClick={()=>{onEditAction();editor.reset();}}>{current?.native?'Reset transform':'Reset to source'}</button>

      </div>
      {!multiple&&<OffsetForm key={JSON.stringify([selected,current?.x,current?.y])} editor={editor} onEditAction={onEditAction} />}
      <div className="flex flex-wrap items-center gap-2">
        <label>Move axis <select aria-label="CAD move axis" className="rounded border" value={axis} onChange={event=>{
          const value=event.currentTarget.value;
          if(value==='free'||value==='x'||value==='y')onAxisChange(value);
        }}>
          <option value="free">Free</option><option value="x">Horizontal only (X)</option><option value="y">Vertical only (Y)</option>
        </select></label>
        <label>Nudge step <select aria-label="CAD nudge step in PDF points" className="rounded border" value={nudgeStep} onChange={event=>{
          const value=CAD_NUDGE_STEPS.find(step=>String(step)===event.currentTarget.value);
          if(value)onNudgeStepChange(value);
        }}>
          {CAD_NUDGE_STEPS.map(step=><option key={step} value={step}>{step} pt</option>)}
        </select></label>
        <label className="inline-flex items-center gap-1" title="Snap drag displacement to the nudge step, measured from where the drag started">
          <input type="checkbox" checked={snapMove} onChange={event=>onSnapMoveChange(event.currentTarget.checked)} />Snap drag
        </label>
      </div>
      <div role="group" aria-label={`Nudge path by ${nudgeStep} PDF points`} className="flex flex-wrap items-center gap-1.5">
        {([['left',-1,0],['right',1,0],['up',0,-1],['down',0,1]] as const).map(([label,dx,dy])=>
          <button key={label} type="button" className={button} disabled={axis==='x'&&dy!==0||axis==='y'&&dx!==0}
            onClick={()=>{onEditAction();editor.nudge(dx*nudgeStep,dy*nudgeStep);}}>Nudge {label}</button>)}
      </div>
      </div>
      <div id={groupsId+'-geometry'} hidden={activeGroup!=='geometry'} className="space-y-1.5 border-t pt-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={button} disabled={current?.hidden||multiple} onClick={()=>{onEditAction();void editor.copy();}} title="Copy full path geometry, without source clip, offset 10 points">Copy geometry</button>
        <button type="button" className={button} onClick={()=>{onEditAction();editor.remove();}}>{multiple?'Delete selection':'Delete path'}</button>
        </div>
      <TransformForm key={"TransformForm:"+selected} editor={editor} onEditAction={onEditAction} />
      <ConstructionControls key={selectedIds.size} editor={editor} onEditAction={onEditAction}/>
      {!multiple&&current?.native&&!current.native.content&&<ControlPointForm key={"ControlPointForm:"+selected} editor={editor} data={current.native} onEditAction={onEditAction}/>}
      {!multiple&&current?.native&&<PathOperationsForm key={"PathOperationsForm:"+selected} editor={editor} data={current.native} onEditAction={onEditAction}/>}
      </div>
      <div id={groupsId+'-appearance'} hidden={activeGroup!=='appearance'} className="border-t pt-1.5">
      <div className="flex flex-wrap items-center gap-1" aria-label="CAD appearance tools">
        <button type="button" className={button} disabled={!editor.activeAppearance} onClick={()=>editor.copyAppearance()}>Copy appearance</button>
        <button type="button" className={button} disabled={!clipboard} onClick={()=>{onEditAction();editor.applyAppearance(clipboard??undefined);}}>Paste appearance</button>
        <button type="button" className={button} disabled={!editor.activeAppearance||!multiple} onClick={()=>{onEditAction();editor.applyAppearance(editor.activeAppearance,true);}}>Match selection</button>
        <button type="button" className={button} disabled={!editor.activeAppearance} onClick={()=>{onEditAction();void editor.selectSimilarAppearance();}}>Select similar paths</button>
        <input aria-label="CAD preset name" placeholder="Preset name" className={field} value={presetName} onChange={e=>setPresetName(e.target.value)}/>
        <button type="button" className={button} disabled={!editor.activeAppearance||!presetName.trim()} onClick={async()=>{if(editor.activeAppearance&&await saveAppearancePreset(presetName,editor.activeAppearance))setPresetName('');}}>Save preset</button>
        <select aria-label="CAD appearance preset" className="rounded border" value={presetId} onChange={e=>setPresetId(e.target.value)}><option value="">Appearance preset</option>{presets.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <button type="button" className={button} disabled={!presets.some(p=>p.id===presetId)} onClick={()=>{onEditAction();editor.applyAppearance(presets.find(p=>p.id===presetId)?.snapshot);}}>Apply preset</button>
      </div>
      </div>
      {canEditContent&&<div id={groupsId+'-content'} hidden={activeGroup!=='content'} className="border-t pt-1.5">
        <ContentEditForm key={selected} editor={editor} onEditAction={onEditAction}/>
      </div>}
    </>}
  </section>;
}
