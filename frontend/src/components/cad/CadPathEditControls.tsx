import { useState } from 'react';
import { MAX_OFFSET_PT } from '@/core/cad-geometry/cadProjectCodec';
import type { useCadPathEditor } from './useCadPathEditor';

type Editor = ReturnType<typeof useCadPathEditor>;
const button='rounded border px-1.5 py-1 disabled:opacity-40';
const field='w-20 rounded border px-1 py-0.5';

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

export function CadPathEditControls({editor,onOpenSaveProject,onEditAction,moveArmed,onToggleMove}:{
  editor:Editor;onOpenSaveProject?:()=>void;onEditAction:()=>void;moveArmed:boolean;onToggleMove:()=>void;
}){
  const {selected,current,latestById}=editor;
  return <section aria-label="CAD path editing" className="h-28 space-y-1.5 overflow-auto rounded border border-slate-300 p-1.5 dark:border-slate-700">
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" className={button} disabled={!editor.canUndo} onClick={()=>{onEditAction();editor.undo();}}>Undo preview edit</button>
      <button type="button" className={button} disabled={!editor.canRedo} onClick={()=>{onEditAction();editor.redo();}}>Redo preview edit</button>
      {onOpenSaveProject&&<button type="button" className={button} onClick={onOpenSaveProject} title="Open the existing Write → Save Project controls">Go to Save Project</button>}
      {latestById.size>0&&<label>Edited paths <select aria-label="Edited CAD paths" className="max-w-44 rounded border" value={selected&&latestById.has(selected)?selected:''}
        onChange={event=>{onEditAction();void editor.pickEdited(event.currentTarget.value);}}>
        <option value="">Choose a path</option>
        {[...latestById.values()].map(e=><option key={e.pathId} value={e.pathId}>{e.pathId}{e.hidden?' · hidden':''}</option>)}
      </select></label>}
    </div>
    {!selected?<p>Select a path on the canvas, or choose an edited path.</p>:<>
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={button+' aria-pressed:bg-sky-100 aria-pressed:text-slate-900'}
          aria-pressed={moveArmed} disabled={current?.hidden} onClick={onToggleMove}>Move path</button>
        {moveArmed&&<span role="status">Drag the selected path. Esc cancels.</span>}
        <span data-testid="source-cad-selected">Selected: {selected}</span>
        {current?.hidden&&<span role="status">Hidden</span>}
        <button type="button" className={button} onClick={()=>{onEditAction();editor.toggleHidden();}}>{current?.hidden?'Restore visibility':'Hide path'}</button>
        <button type="button" className={button} disabled={!current} onClick={()=>{onEditAction();editor.reset();}}>Reset to source</button>
      </div>
      <OffsetForm key={JSON.stringify([selected,current?.x,current?.y])} editor={editor} onEditAction={onEditAction} />
      <div role="group" aria-label="Nudge path by 4 PDF points" className="flex flex-wrap items-center gap-1.5">
        {([['left',-4,0],['right',4,0],['up',0,-4],['down',0,4]] as const).map(([label,dx,dy])=>
          <button key={label} type="button" className={button} onClick={()=>{onEditAction();editor.nudge(dx,dy);}}>Nudge {label}</button>)}
      </div>
    </>}
  </section>;
}
