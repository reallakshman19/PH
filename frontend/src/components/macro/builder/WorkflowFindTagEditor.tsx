import { useState } from 'react';
import { defaultFindTagConfig, readFindTagRows, resolveFindTagOcrOptions, type FindTagConfig, type FindTagRow, type FindTagOcrOptions } from '@/core/macro/psIsonote/workflowFindTag';
import { persistWorkflowAsset, workflowResourceLabel } from '@/core/macro/resources/workflowAssets';
import type { MacroStep } from '@/core/macro/types';
import type { WorkflowDonor } from './WorkflowDonorEditor';
import { WorkflowGrid } from './WorkflowGrid';
import { MacroFieldEditor } from './MacroFieldEditor';

type Step=Extract<MacroStep,{op:'place_isonote_batch'}>;
const input='border rounded px-1 py-1 w-full bg-transparent';
export function WorkflowFindTagEditor({step,onChange,onBind}:{step:Step;onChange:(patch:Partial<MacroStep>)=>void;onBind:(items:Record<string,WorkflowDonor>)=>void}){
  const [message,setMessage]=useState('');
  const [remember,setRemember]=useState(false);
  const config=step.findTag??defaultFindTagConfig();
  const patch=(next:Partial<FindTagConfig>)=>onChange({placements:[],findTag:{...config,...next}});
  const ocr=resolveFindTagOcrOptions(config.ocr);
  const patchOcr=(next:Partial<FindTagOcrOptions>)=>patch({ocr:{...config.ocr,...next}});
  const layout=(next:Partial<FindTagConfig['layout']>)=>patch({layout:{...config.layout,...next}});
  const rowPatch=(index:number,key:keyof FindTagRow,value:string)=>patch({rows:config.rows.map((row,i)=>i===index?{...row,[key]:value}:row)});
  async function load(file:File){
    try{
      const bytes=new Uint8Array(await file.arrayBuffer());
      const delimiter=file.name.toLowerCase().endsWith('.tsv')?'\t':config.delimiter;
      const rows=readFindTagRows(new TextDecoder().decode(bytes),{...config,delimiter});
      setMessage('');
      if(config.source==='inline'){patch({rows,delimiter});return;}
      let ref=file.name+' ('+crypto.randomUUID().slice(0,8)+')';
      if(remember)try{ref=await persistWorkflowAsset({name:file.name,kind:'csv',bytes});}catch(error){setMessage('Browser storage unavailable; mapping is available this session. '+String(error));}
      onBind({[ref]:{name:file.name,bytes,pageCount:0}});
      patch({resourceId:ref,delimiter});
      setMessage(rows.length+' rows read using the current column settings.');
    }catch(error){setMessage(String(error));}
  }
  if(!step.findTag)return <section className="space-y-2"><p>{step.placements.length} previously planned callouts. These coordinates belong to the original PDF.</p><button type="button" className="macro-builder-btn" onClick={()=>onChange({placements:[],findTag:defaultFindTagConfig()})}>Convert to runtime Find and Tag</button></section>;
  return <section className="space-y-3" aria-label="Find and Tag configuration">
    <MacroFieldEditor field={{name:'selector',label:'Search pages',kind:'page-selector',required:true}} value={config.selector} onChange={selector=>patch({selector:selector as FindTagConfig['selector']})}/>
    <label className="block text-xs">Mapping source<select className={input} value={config.source} onChange={e=>patch({source:e.currentTarget.value as FindTagConfig['source']})}><option value="inline">Editable mapping table</option><option value="resource">CSV resource at runtime</option></select></label>
    <div className="grid grid-cols-2 gap-2 text-xs">
      <label>Delimiter<select className={input} value={config.delimiter} onChange={e=>patch({delimiter:e.currentTarget.value as FindTagConfig['delimiter']})}>{[[',','Comma'],['\t','Tab'],[';','Semicolon'],['|','Pipe']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label><input type="checkbox" checked={config.hasHeader} onChange={e=>patch({hasHeader:e.currentTarget.checked})}/> First row is column headers</label>
      {(['findColumn','labelColumn','noteColumn'] as const).map(key=><label key={key}>{key==='findColumn'?'Find column':key==='labelColumn'?'Label column (0 = none)':'Callout column'}<input className={input} type="number" min={key==='labelColumn'?0:1} value={config[key]===undefined?0:config[key]+1} onChange={e=>{const n=Number(e.currentTarget.value);patch({[key]:key==='labelColumn'&&n===0?undefined:Math.max(0,n-1)});}}/></label>)}
    </div>
    <label className="block text-xs">Load mapping file<input type="file" accept=".csv,.tsv,.txt" onChange={e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void load(file);}}/></label>
    {config.source==='resource'?<><label className="text-xs"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.currentTarget.checked)}/> Keep mapping file in browser storage</label><p className="text-xs">{config.resourceId?workflowResourceLabel(config.resourceId):'No file bound'}</p></>:<>
      <label className="block text-xs">Paste Excel / CSV rows<textarea className={input} rows={2} placeholder="Paste Find, Label and Callout cells" onPaste={e=>{const text=e.clipboardData.getData('text/plain');if(!text)return;e.preventDefault();try{patch({rows:readFindTagRows(text,{...config,delimiter:text.includes('\t')?'\t':config.delimiter})});setMessage('');}catch(error){setMessage(String(error));}}}/></label>
      <WorkflowGrid label="Find and Tag mappings" rows={config.rows} addLabel="Add mapping" onAdd={()=>patch({rows:[...config.rows,{find:'',label:'',note:''}]})} onRemove={i=>patch({rows:config.rows.filter((_,r)=>r!==i)})}
        columns={(['find','label','note'] as const).map(key=>({key,label:key==='note'?'Callout':key==='find'?'Find':'Label (optional)',render:(row:FindTagRow,i:number)=><textarea className={input} rows={key==='note'?2:1} aria-label={key+' '+(i+1)} value={row[key]} onChange={e=>rowPatch(i,key,e.currentTarget.value)}/> }))}/>
    </>}
    <div className="grid grid-cols-2 gap-2 text-xs">
      <label>Recognition<select className={input} value={config.recognition} onChange={e=>patch({recognition:e.currentTarget.value as FindTagConfig['recognition']})}><option value="native">Native PDF text</option><option value="auto">Native, OCR on textless pages</option><option value="mixed">Native + OCR for mixed scanned pages</option><option value="ocr">OCR every selected page + native text</option></select></label>
      <label>Box placement<select className={input} value={config.layout.placement??'auto'} onChange={e=>layout({placement:e.currentTarget.value as FindTagConfig['layout']['placement']})}><option value="auto">Automatic collision-aware</option><option value="left">Prefer left</option><option value="right">Prefer right</option></select></label>
      {(['noteWidth','fontSize','gap','pageMargin'] as const).map(key=><label key={key}>{({noteWidth:'Box width',fontSize:'Font size',gap:'Gap',pageMargin:'Page margin'})[key]} (pt)<input className={input} type="number" min={1} value={config.layout[key]??''} onChange={e=>layout({[key]:e.currentTarget.value?Number(e.currentTarget.value):undefined})}/></label>)}
      {(['backgroundColor','textColor','borderColor'] as const).map(key=><label key={key}>{({backgroundColor:'Box fill',textColor:'Font color',borderColor:'Border color'})[key]}<input className={input} value={config.layout[key]??''} placeholder={key==='backgroundColor'?'White / transparent':'Auto'} onChange={e=>layout({[key]:e.currentTarget.value||undefined})}/></label>)}
      <label><input type="checkbox" checked={config.skipExisting} onChange={e=>patch({skipExisting:e.currentTarget.checked})}/> Skip existing occurrences</label>
      <label><input type="checkbox" checked={config.layout.includeFamily!==false} onChange={e=>layout({includeFamily:e.currentTarget.checked})}/> Include optional label</label>
    </div>
    {config.recognition!=='native'&&<details className="border rounded p-2 text-xs" open><summary>OCR recognition and resource settings</summary><div className="grid grid-cols-2 gap-2 mt-2">
      <label>Profile<select className={input} value={ocr.profile} onChange={e=>patchOcr({profile:e.currentTarget.value as FindTagOcrOptions['profile']})}><option value="engineering-drawing">Engineering drawing</option><option value="clean-scan">Clean scan</option><option value="low-quality-scan">Low-quality scan</option><option value="table-heavy">Table-heavy</option></select></label>
      <label>Retry policy<select className={input} value={ocr.retry} onChange={e=>patchOcr({retry:e.currentTarget.value as FindTagOcrOptions['retry']})}><option value="none">No retry</option><option value="low-quality-scan">Retry incomplete OCR with low-quality profile</option></select></label>
      <label>Languages (codes)<input className={input} value={ocr.languages.join(',')} onChange={e=>patchOcr({languages:e.currentTarget.value.split(',')})}/></label>
      <label>Raster scale<input className={input} type="number" min={0.5} step={0.5} value={ocr.scale} onChange={e=>patchOcr({scale:Number(e.currentTarget.value)})}/></label>
      <label>Maximum raster pixels<input className={input} type="number" min={1} step={1000000} value={ocr.maxCanvasPixels} onChange={e=>patchOcr({maxCanvasPixels:Number(e.currentTarget.value)})}/></label>
      <label>Minimum word confidence (%)<input className={input} type="number" min={0} max={100} value={ocr.minimumConfidence*100} onChange={e=>patchOcr({minimumConfidence:Number(e.currentTarget.value)/100})}/></label>
      <label>Image cleanup<select className={input} value={ocr.cleanup} onChange={e=>patchOcr({cleanup:e.currentTarget.value as FindTagOcrOptions['cleanup']})}><option value="none">Original pixels</option><option value="contrast">Contrast</option><option value="sauvola">Adaptive threshold</option></select></label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={ocr.reuseWorker} onChange={e=>patchOcr({reuseWorker:e.currentTarget.checked})}/> Reuse OCR worker during workflow</label>
      <label>OCR cache limit (MB, 0 = off)<input className={input} type="number" min={0} step={1} value={ocr.cacheBytes/1_000_000} onChange={e=>patchOcr({cacheBytes:Number(e.currentTarget.value)*1_000_000})}/></label>
      <label>Cached pages (0 = off)<input className={input} type="number" min={0} value={ocr.cachePages} onChange={e=>patchOcr({cachePages:Number(e.currentTarget.value)})}/></label>
      <p className="col-span-2">Production engine: Tesseract.js. Native text remains available if OCR fails; incomplete pages produce warnings.</p>
    </div></details>}
    <label className="block text-xs">PDF mutation execution<select className={input} value={config.mutationMode??'worker'} onChange={e=>patch({mutationMode:e.currentTarget.value as 'worker'|'main'})}><option value="worker">Dedicated worker</option><option value="main">Main thread</option></select></label>
    <label className="block text-xs">Worker unavailable<select className={input} value={config.workerRecovery??'main'} onChange={e=>patch({workerRecovery:e.currentTarget.value as 'main'|'skip'})}><option value="main">Continue on main thread with warning</option><option value="skip">Retain completed groups</option></select></label>
    <label className="block text-xs">PDF serialization<select className={input} value={config.serialization??'incremental'} onChange={e=>patch({serialization:e.currentTarget.value as 'incremental'|'full'})}><option value="incremental">Incremental update</option><option value="full">Full native rewrite</option></select></label>
    <label className="block text-xs">Pages per scan/write group (0 = bulk)<input className={input} type="number" min={0} value={config.scanBatchPages??16} onChange={e=>patch({scanBatchPages:Number(e.currentTarget.value)})}/></label>
    <label className="block text-xs">Callouts per write group (0 = one bulk write)<input className={input} type="number" min={0} value={config.writeBatchSize??100} onChange={e=>patch({writeBatchSize:Number(e.currentTarget.value)})}/></label>
    <p className="text-xs">Find is literal, case-insensitive and does not require a PS prefix. Unmatched rows and unsafe placements are reported; other matches continue.</p>
    {message&&<p role="status" className="text-xs text-amber-700">{message}</p>}
  </section>;
}
