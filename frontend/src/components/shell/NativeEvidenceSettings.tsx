import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { clearNativeEvidenceCache, getNativeEvidenceBudget, getNativeEvidenceDiagnostics,
  INITIAL_NATIVE_EVIDENCE_BUDGET, setNativeEvidenceBudget } from '@/core/document-source/nativeEvidenceCache';

const fields=[
  {key:'maxEntries',label:'Retained page evidence entries',scale:1},
  {key:'maxItems',label:'Retained text / geometry items',scale:1},
  {key:'maxChars',label:'Retained text characters',scale:1},
  {key:'maxEstimatedBytes',label:'Estimated payload budget (MiB)',scale:1024*1024},
] as const;
export function NativeEvidenceSettings(){
  const [budget,setBudget]=useState(getNativeEvidenceBudget);
  const [stats,setStats]=useState(getNativeEvidenceDiagnostics);
  const [notice,setNotice]=useState('');
  const apply=()=>{
    try{setNativeEvidenceBudget(budget);setStats(getNativeEvidenceDiagnostics());setNotice('Evidence cache settings applied.');}
    catch(error){setNotice(error instanceof Error?error.message:String(error));}
  };
  return <>
    <p className="mb-3 mt-1 text-sm text-slate-600 dark:text-slate-300">Shared native text and geometry retention. Setting entries to zero disables optional retention, not analysis or export.</p>
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map(({key,label,scale})=><label key={key} className="flex flex-col gap-1 text-sm">
        <span>{label}</span>
        <input type="number" min={0} step={1} value={budget[key]/scale}
          onChange={event=>setBudget(old=>({...old,[key]:Number(event.target.value)*scale}))}
          className="min-h-10 rounded-md border border-slate-300 bg-transparent px-2 dark:border-slate-600" />
      </label>)}
    </div>
    <div className="mt-3 flex flex-wrap gap-2">
      <Button variant="secondary" onClick={apply}>Apply cache settings</Button>
      <Button variant="secondary" onClick={()=>{setBudget({...INITIAL_NATIVE_EVIDENCE_BUDGET});setNotice('Defaults restored in form; apply to save.');}}>Restore defaults</Button>
      <Button variant="secondary" onClick={()=>{clearNativeEvidenceCache();setStats(getNativeEvidenceDiagnostics());setNotice('Retained evidence cleared.');}}>Clear cache</Button>
      <Button variant="secondary" onClick={()=>setStats(getNativeEvidenceDiagnostics())}>Refresh usage</Button>
    </div>
    <p className="mt-3 text-xs text-slate-600 dark:text-slate-300">{stats.entries} entries · {stats.items.toLocaleString()} items · {(stats.estimatedBytes/1024/1024).toFixed(2)} MiB estimated payload · {stats.hits} cache hits</p>
    {notice&&<p role="status" className="mt-2 text-sm">{notice}</p>}
  </>;
}
