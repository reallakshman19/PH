import {useState} from 'react';
import type {EngineeringModel,EngineeringOptions} from '@/core/engineering-v3/engineering';
import {deriveQuantities} from '@/core/engineering-v3/quantities';
import {compareSchedule,type MaterialSchedule,type MaterialRow} from '@/core/engineering-v3/materialSchedule';
const btn='rounded border px-2 py-1',field='rounded border px-1 py-1 dark:bg-slate-900';
export default function MaterialSchedulePanel({model,options,onChange,onReadCorrected,onReadRegion,regions,busy}:{model:EngineeringModel;options:EngineeringOptions;onChange:(options:EngineeringOptions)=>void;onReadCorrected:()=>void;onReadRegion:(id:string)=>void;regions:readonly {id:string;name:string}[];busy:boolean}){
 const schedules=options.materialSchedules??[],links=model.materialLinks,[regionId,setRegionId]=useState(''),[active,setActive]=useState('');
 const rows=compareSchedule(schedules,model.components,deriveQuantities(model).items,links);
 const replace=(id:string,patch:Partial<MaterialRow>)=>onChange({...options,materialSchedules:schedules.map(s=>({...s,rows:s.rows.map(r=>r.id===id?{...r,...patch}:r)}))});
 const selected=rows.find(r=>r.id===active);
 const add=()=>{
  const id='manual/'+crypto.randomUUID(),row:MaterialRow={id,item:'',description:'',size:'',code:'',quantity:'',section:''};
  const manual=schedules.find(s=>s.id==='manual');
  const next:MaterialSchedule[]=manual?schedules.map(s=>s.id==='manual'?{...s,rows:[...s.rows,row]}:s):[...schedules,{id:'manual',title:'Manual material schedule',rows:[row]}];
  onChange({...options,materialSchedules:next});setActive(id);
 };
 return <section className="space-y-2 border rounded p-2" aria-label="Material schedule comparison">
  <strong>Drawing material schedule — separate from installed model quantities</strong>
  <div className="flex flex-wrap items-center gap-1">
   <button className={btn} onClick={onReadCorrected}>Reuse corrected OCR tables on this page</button>
   <select className={field} value={regionId} onChange={e=>setRegionId(e.target.value)}><option value="">Select saved material table region</option>{regions.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select>
   <button className={btn} onClick={()=>{if(regionId)onReadRegion(regionId);}} disabled={busy||!regionId}>Read selected table using OCR</button>
   <button className={btn} onClick={add}>Add material row</button>
  </div>
  <div className="overflow-auto"><table className="w-full border-collapse text-left"><thead><tr>{['Item','Description','Size as printed','Item code','Schedule quantity','Linked model count','Count difference','Known installed mm'].map(v=><th className="border p-1" key={v}>{v}</th>)}</tr></thead>
   <tbody>{rows.map(r=><tr key={r.id}><td className="border p-1"><button className={btn} onClick={()=>setActive(r.id)} aria-pressed={active===r.id}>{r.item||'(item)'}</button></td>{(['description','size','code','quantity'] as const).map(k=><td key={k} className="border p-1"><input className={field+' w-full'} key={r[k]} defaultValue={r[k]} onBlur={e=>replace(r.id,{[k]:e.target.value})}/></td>)}<td className="border p-1">{r.matchingCount}{r.linkedCount!==r.matchingCount?' ('+r.linkedCount+' linked)':''}</td><td className="border p-1">{r.countDifference??'—'}</td><td className="border p-1">{r.kind==='pipe'?r.knownInstalledLengthMm.toFixed(1)+(r.unknownLengths?' + unknown':''):'—'}</td></tr>)}</tbody></table></div>
  {selected&&<div className="space-y-1"><label>Item number <input className={field} key={selected.id+selected.item} defaultValue={selected.item} onBlur={e=>replace(selected.id,{item:e.target.value})}/></label>
   <p>{selected.schedule} · {selected.description} · {selected.section}</p>
   <label>Link an actual component <select className={field} value="" onChange={e=>{if(e.target.value)onChange({...options,materialLinks:{...links,[e.target.value]:selected.id}});}}><option value="">Select component</option>{model.components.map((c,i)=><option key={c.id} value={c.id}>{i+1} · {c.kind}{c.attributes.lineTag?' · '+c.attributes.lineTag:''}{links[c.id]?' (linked)':''}</option>)}</select></label>
   {model.components.filter(c=>links[c.id]===selected.id).map(c=><button className={btn} key={c.id} onClick={()=>{const next={...links};delete next[c.id];onChange({...options,materialLinks:{...next,[c.id]:''}});}}>Unlink {c.kind}</button>)}
   <button className={btn} onClick={()=>{const next=Object.fromEntries(Object.entries(links).filter(([,v])=>v!==selected.id));onChange({...options,materialSchedules:schedules.map(s=>({...s,rows:s.rows.filter(r=>r.id!==selected.id)})),materialLinks:next});setActive('');}}>Remove row</button>
  </div>}
  <p>Schedule stock/fabrication lengths are not installed centerline lengths. Linking does not create geometry or assign physical OD from nominal size.</p>
 </section>;
}
