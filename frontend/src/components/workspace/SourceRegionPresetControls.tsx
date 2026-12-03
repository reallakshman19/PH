import { useEffect,useState } from 'react';
import {
  BUILTIN_REGION_PRESETS, REGION_PRESET_STORAGE_KEY, deleteRegionPreset, loadRegionPresets, saveRegionPreset,
  type PresetSettings,type RegionPresetOption,type SourceRegionPreset,
} from '@/core/engineering-workspace/sourceRegionPresets';

const button='rounded border px-2 py-1 disabled:opacity-50';
const field='rounded border px-2 py-1 dark:bg-slate-900';
type LocalPresets={items:SourceRegionPreset[];available:boolean};
function loadLocal():LocalPresets {
  try {return {items:loadRegionPresets(window.localStorage),available:true};}
  catch {return {items:[],available:false};}
}

export function SourceRegionPresetControls({disabled,settings,onApply}:{
  disabled:boolean;settings:PresetSettings;onApply:(preset:RegionPresetOption)=>void;
}) {
  const [{items,available},setLocal]=useState(loadLocal);
  const [id,setId]=useState('');
  const [name,setName]=useState('');
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    function refresh(event:StorageEvent) {
      if(event.key===null||event.key===REGION_PRESET_STORAGE_KEY)setLocal(loadLocal());
    }
    window.addEventListener('storage',refresh);
    return ()=>window.removeEventListener('storage',refresh);
  },[]);
  const custom=items.some(item=>item.id===id);
  const selected=[...BUILTIN_REGION_PRESETS,...items].find(p=>p.id===id);
  function save(){
    setError('');setStatus('');
    try {
      const saved=saveRegionPreset(window.localStorage,'region-preset-'+crypto.randomUUID(),name,settings);
      setLocal(loadLocal());setId(saved.id);setName('');setStatus('Preset saved in this browser.');
    }catch(reason){setError(reason instanceof Error?reason.message:'Preset could not be saved.');}
  }
  function remove(){
    setError('');setStatus('');
    try{deleteRegionPreset(window.localStorage,id);setLocal(loadLocal());setId('');setStatus('Custom preset removed.');}
    catch(reason){setError(reason instanceof Error?reason.message:'Preset could not be removed.');}
  }
  return <fieldset className="w-full space-y-1 rounded border px-2 pb-2">
    <legend className="px-1 font-semibold">Reusable settings</legend>
    <div className="flex flex-wrap items-center gap-2">
      <label>Preset <select className={field} aria-label="Region preset" disabled={disabled} value={selected?id:''}
        onChange={event=>{setId(event.target.value);setStatus('');setError('');}}>
        <option value="">Choose a preset</option>
        <optgroup label="Built-in">{BUILTIN_REGION_PRESETS.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
        {items.length>0&&<optgroup label="My presets">{items.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>}
      </select></label>
      <button type="button" className={button} disabled={disabled||!selected} onClick={()=>{
        if(selected){onApply(selected);setError('');setStatus('Settings applied to the draft. Use Save region to keep them.');}
      }}>Apply preset</button>
      {custom&&<button type="button" className={button} disabled={disabled||!available} onClick={remove}>Remove custom preset</button>}
    </div>
    <details>
      <summary>Save current settings as a preset</summary>
      {available?<div className="mt-1 flex flex-wrap items-center gap-2">
        <label>Preset name <input className={field} maxLength={50} value={name} disabled={disabled}
          onChange={event=>setName(event.target.value)} /></label>
        <button type="button" className={button} disabled={disabled||!name.trim()} onClick={save}>Save preset</button>
      </div>:<p>Custom presets are unavailable in this browser. Built-in presets still work.</p>}
      <p>Names and tool settings stay in this browser. Regions, measurements, approvals and results are not copied.</p>
    </details>
    {status&&<p role="status">{status}</p>}
    {error&&<p role="alert">{error}</p>}
  </fieldset>;
}
