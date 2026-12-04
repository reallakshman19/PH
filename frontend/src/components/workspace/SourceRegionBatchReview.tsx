import { useEffect,useRef,useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import { useEngineeringStore } from '@/core/engineering-workspace/store';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { captureDocumentMutationOwner,isDocumentMutationOwnerCurrent } from '@/core/session/mutationOwner';
import { REGION_BATCH_MAX_ITEMS,runGuidedRegionBatch,summarizeGuidedPreview,type GuidedBatchRow } from '@/core/ocr/guidedRegionBatch';
import { GuidedRegionOcrResultView,guidedOcrLabels } from './GuidedRegionOcr';

const button='rounded border px-2 py-1 disabled:opacity-50';
const labels={queued:'Queued',reading:'Reading',ready:'Ready',failed:'Could not preview',cancelled:'Cancelled',stale:'Source changed'};

export function SourceRegionBatchReview({pdf,regions,onBack}:{
  pdf:PDFDocumentProxy;regions:readonly SourceRegion[];onBack:()=>void;
}) {
  const [selected,setSelected]=useState<ReadonlySet<string>>(new Set());
  const [rows,setRows]=useState<readonly GuidedBatchRow[]>([]);
  const [query,setQuery]=useState('');
  const [onlyAttention,setOnlyAttention]=useState(false);
  const [activePreview,setActivePreview]=useState<string>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>{const ctl=active.current;active.current=null;ctl?.abort();},[]);

  const filtered=regions.filter(region=>`${region.name} page ${region.pageNumber}`.toLowerCase().includes(query.trim().toLowerCase()));
  const selectedRegions=regions.filter(region=>selected.has(region.id));
  const finished=rows.filter(row=>row.status!=='queued'&&row.status!=='reading').length;
  const preview=rows.find(row=>row.region.id===activePreview&&regions.includes(row.region));
  async function run(){
    if(active.current||!selectedRegions.length)return;
    const owner=captureDocumentMutationOwner();
    const controller=new AbortController();
    active.current=controller;setBusy(true);setRows([]);setError('');setActivePreview(undefined);setOnlyAttention(false);
    const isCurrent=()=>{
      if(!isDocumentMutationOwnerCurrent(owner))return false;
      const current=new Set(useEngineeringStore.getState().current.regions??[]);
      return selectedRegions.every(region=>current.has(region));
    };
    try{
      const {getGuidedRegionOcrSettings,reviewGuidedOcrRegion}=await import('@/core/ocr/guidedRegionOcr');
      controller.signal.throwIfAborted();
      const settings=getGuidedRegionOcrSettings();
      await runGuidedRegionBatch({regions:selectedRegions,signal:controller.signal,isCurrent,
        onUpdate:next=>{if(active.current===controller)setRows(next);},
        read:async(region,signal)=>{
          signal.throwIfAborted();
          const page=await raceWithAbort(pdf.getPage(region.pageNumber),signal,'load region page for the batch');
          return reviewGuidedOcrRegion({document:pdf,page,region,owner,signal,settings});
        },
      });
    }catch(reason){
      if(active.current===controller&&!controller.signal.aborted)setError(reason instanceof Error?reason.message:'The batch could not run.');
    }finally{
      if(active.current===controller){active.current=null;setBusy(false);}
    }
  }
  return <section aria-label="Batch OCR review" className="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={button} onClick={onBack}>Back to Source Regions</button>
      <h3 className="font-semibold">Batch OCR review</h3>
    </div>
    <p>Choose up to {REGION_BATCH_MAX_ITEMS} saved source regions. Each uses its saved content type and image cleanup. Results are temporary previews.</p>
    <label>Find regions <input type="search" className="rounded border px-2 py-1 dark:bg-slate-900" value={query}
      onChange={event=>setQuery(event.target.value)} /></label>
    <fieldset className="max-h-44 space-y-1 overflow-auto rounded border p-2">
      <legend>Saved regions</legend>
      {filtered.length===0&&<p>No matching regions.</p>}
      {filtered.map(region=><label key={region.id} className="flex items-start gap-2">
        <input type="checkbox" checked={selected.has(region.id)} disabled={busy||(!selected.has(region.id)&&selectedRegions.length>=REGION_BATCH_MAX_ITEMS)}
          onChange={event=>{
            const checked=event.target.checked;
            setSelected(previous=>{
              const next=new Set(previous);
              if(checked&&next.size<REGION_BATCH_MAX_ITEMS)next.add(region.id);
              else if(!checked)next.delete(region.id);
              return next;
            });
          }}/>
        <span>{region.name} · page {region.pageNumber} · {guidedOcrLabels[region.ocrProfile??'clean-text']}</span>
      </label>)}
    </fieldset>
    <div className="flex flex-wrap items-center gap-2">
      <span>{selectedRegions.length} of {REGION_BATCH_MAX_ITEMS} selected</span>
      <button type="button" className={button} disabled={busy||!selectedRegions.length} onClick={()=>void run()}>Run selected regions</button>
      {busy&&<button type="button" className={button} onClick={()=>active.current?.abort()}>Cancel batch</button>}
    </div>
    {error&&<p role="alert">{error}</p>}
    {!!rows.length&&<section aria-label="Batch results" className="space-y-2 border-t pt-2">
      <div role="status">{finished} of {rows.length} finished{busy?' · running':''}</div>
      <label><input type="checkbox" checked={onlyAttention} onChange={e=>setOnlyAttention(e.target.checked)} /> Show only results needing review</label>
      <ul>
        {rows.map(row=>{
          const current=regions.includes(row.region);
          const summary=current&&row.result?summarizeGuidedPreview(row.result):undefined;
          const attention=!current||row.status==='failed'||row.status==='stale'||summary?.needsReview;
          if(onlyAttention&&!attention)return null;
          return <li key={row.region.id} className="flex flex-wrap items-center gap-2 border-b py-2">
            <strong>{row.region.name} · page {row.region.pageNumber}</strong>
            <span>{!current?'Source changed':labels[row.status]}</span>
            {current&&(row.detail||summary?.detail)&&<span>{row.detail||summary?.detail}</span>}
            {summary?.needsReview&&<span className="text-amber-700 dark:text-amber-300">Needs review</span>}
            {current&&row.result&&<button type="button" className={button} onClick={()=>setActivePreview(row.region.id)}
              aria-label={`Review ${row.region.name}`}>Open preview</button>}
          </li>;
        })}
      </ul>
      {preview?.result&&<div key={preview.region.id} className="space-y-2">
        <h4 className="font-semibold">Reviewing {preview.region.name}</h4>
        <GuidedRegionOcrResultView result={preview.result}/>
      </div>}
    </section>}
  </section>;
}
