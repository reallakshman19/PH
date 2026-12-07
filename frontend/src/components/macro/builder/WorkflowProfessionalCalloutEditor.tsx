import { useState } from 'react';
import type { ProfessionalCalloutModel,VectorArrow } from '@/core/macro/psIsonote/professional/model';
import { rebuildWorkflowCallout,type CalloutDraftPatch } from '@/core/macro/psIsonote/professional/workflowCalloutDraft';
const cls='w-full border rounded px-1 py-1 bg-transparent';
export function WorkflowProfessionalCalloutEditor({model,onChange}:{model:ProfessionalCalloutModel;onChange:(model:ProfessionalCalloutModel)=>void}){
  const [message,setMessage]=useState('');
  function patch(update:CalloutDraftPatch){try{onChange(rebuildWorkflowCallout(model,update));setMessage('');}catch(error){setMessage('Previous usable callout retained. '+String(error));}}
  const head=model.primitives.find((p):p is VectorArrow=>p.type==='arrow')?.headStyle??'filled-triangle';
  const field=(name:string,value:number,onValue:(value:number)=>void,min=0)=><label className="text-xs">{name}<input className={cls} type="number" min={min} value={value} onChange={e=>{const n=Number(e.currentTarget.value);if(Number.isFinite(n)&&n>=min)onValue(n);}}/></label>;
  return <section className="space-y-2" aria-label="Professional callout configuration">
    <div className="grid grid-cols-2 gap-2 text-xs">
      {(['psNo','tag','confidence'] as const).map(key=><label key={key}>{key==='psNo'?'Reference':key==='tag'?'Label':'Confidence (optional)'}<input className={cls} value={model[key]} onChange={e=>patch({[key]:e.currentTarget.value})}/></label>)}
      <label className="col-span-2">Callout text<textarea className={cls} rows={3} value={model.note} onChange={e=>patch({note:e.currentTarget.value})}/></label>
      {field('Target X (pt)',model.targetPoint.x,x=>patch({targetPoint:{...model.targetPoint,x}}))}
      {field('Target Y (pt)',model.targetPoint.y,y=>patch({targetPoint:{...model.targetPoint,y}}))}
      {field('Box X (pt)',model.box.x,x=>patch({box:{...model.box,x}}))}
      {field('Box Y (pt)',model.box.y,y=>patch({box:{...model.box,y}}))}
      {field('Box width (pt)',model.box.width,width=>patch({box:{...model.box,width}}),20)}
      {field('Font size (pt)',model.style.fontSize,fontSize=>patch({style:{...model.style,fontSize}}),1)}
      {field('Border / leader width (pt)',model.style.borderWidth,borderWidth=>patch({style:{...model.style,borderWidth}}))}
      <label>Arrowhead<select className={cls} value={head} onChange={e=>patch({headStyle:e.currentTarget.value as VectorArrow['headStyle']})}>{[['filled-triangle','Filled triangle'],['open','Open arrow'],['dot','Dot'],['none','None']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      {(['backgroundColor','textColor','borderColor','leaderColor'] as const).map(key=><label key={key}>{({backgroundColor:'Box fill',textColor:'Font color',borderColor:'Box border',leaderColor:'Leader color'})[key]}<span className="flex gap-1"><input type="color" value={/^#[a-f0-9]{6}$/i.test(model.style[key])?model.style[key]:'#000000'} onChange={e=>patch({style:{...model.style,[key]:e.currentTarget.value}})}/><input className={cls} value={model.style[key]} onChange={e=>patch({style:{...model.style,[key]:e.currentTarget.value}})}/></span></label>)}
    </div>
    <p className="text-xs">Coordinates are in the displayed page's top-left space. Box height follows text. Editing regenerates the standard vector leader and box; imported custom leader paths are retained until edited.</p>
    {message&&<p role="status" className="text-xs text-amber-700">{message}</p>}
  </section>;
}
