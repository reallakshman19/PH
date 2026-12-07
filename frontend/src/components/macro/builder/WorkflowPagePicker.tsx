import { useEffect, useRef, useState } from 'react';
import { PdfRendererAdapter, type ThumbnailRenderResource, type PdfDocumentLease } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { loadWorkflowAsset } from '@/core/macro/resources/workflowAssets';

const windowSize = 12;
export function toggleWorkflowPage(pages: number[], page: number, anchor?: number, shift = false, single = false): number[] {
  if (single) return [page];
  if (shift && anchor !== undefined) {
    const range = Array.from({length: Math.abs(page-anchor)+1}, (_,i)=>anchor+i*Math.sign(page-anchor));
    return [...new Set([...pages,...range])];
  }
  return pages.includes(page) ? pages.filter(p=>p!==page) : [...pages,page];
}
export function WorkflowPagePicker({bytes, resourceId, count, pages, onChange, single=false, label='Choose page thumbnails'}:{
  bytes?:Uint8Array; resourceId?:string; count:number; pages:number[]; onChange:(pages:number[])=>void; single?:boolean; label?:string;
}) {
  const [open,setOpen]=useState(false);
  const [start,setStart]=useState(0);
  const [urls,setUrls]=useState<Record<number,string>>({});
  const [message,setMessage]=useState('');
  const anchor=useRef<number|undefined>(undefined);
  const first=Math.min(start,Math.max(0,Math.floor((count-1)/windowSize)*windowSize));
  useEffect(()=>{
    if(!open) return;
    const controller=new AbortController();
    const resources:ThumbnailRenderResource[]=[];
    let lease:PdfDocumentLease|undefined;
    void (async()=>{
      await Promise.resolve();
      if(controller.signal.aborted)return;
      setUrls({});setMessage('');
      try {
        const input=bytes??(resourceId?(await loadWorkflowAsset(resourceId))?.bytes:undefined);
        if(!input) throw new Error('Source PDF not available. You can still enter page numbers.');
        if(controller.signal.aborted)return;
        lease=await PdfRendererAdapter.acquireDocument(input);
        if(controller.signal.aborted)return;
        for(let i=first+1;i<=Math.min(first+windowSize,count,lease.doc.numPages);i++){
          if(controller.signal.aborted)break;
          const page=await lease.doc.getPage(i);
          try {
            const thumb=await PdfRendererAdapter.renderThumbnailResource(page,controller.signal,110);
            if(controller.signal.aborted){thumb.dispose();break;}
            resources.push(thumb);setUrls(prev=>({...prev,[i]:thumb.imageUrl}));
          } catch(error) {if(!controller.signal.aborted)setMessage('Some previews unavailable: '+String(error));}
        }
      }catch(error){if(!controller.signal.aborted)setMessage(String(error));}
      finally{await lease?.release();}
    })();
    return ()=>{controller.abort();resources.forEach(r=>r.dispose());};
  },[open,bytes,resourceId,count,first]);
  return <div className="space-y-2">
    <button type="button" className="macro-builder-btn" onClick={()=>setOpen(v=>!v)}>{open?'Hide thumbnails':label}</button>
    {open&&<div className="border rounded p-2 space-y-2" aria-label="PDF page thumbnails">
      <div className="flex flex-wrap gap-2 items-center text-xs">
        {!single&&<><button type="button" onClick={()=>onChange(Array.from({length:count},(_,i)=>i+1))}>All</button><button type="button" onClick={()=>onChange([])}>Clear</button></>}
        <button type="button" disabled={first===0} onClick={()=>setStart(first-windowSize)}>Previous</button>
        <span>{count?first+1:0}–{Math.min(first+windowSize,count)} of {count}</span>
        <button type="button" disabled={first+windowSize>=count} onClick={()=>setStart(first+windowSize)}>Next</button>
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
        {Array.from({length:Math.max(0,Math.min(windowSize,count-first))},(_,i)=>first+i+1).map(page=><button key={page} type="button" aria-label={'Choose page '+page} aria-pressed={pages.includes(page)}
          className={'border rounded p-1 text-xs '+(pages.includes(page)?'ring-2 ring-blue-500':'')}
          onClick={e=>{onChange(toggleWorkflowPage(pages,page,anchor.current,e.shiftKey,single));anchor.current=page;}}>
          {urls[page]?<img src={urls[page]} alt={'PDF page '+page} className="w-full h-24 object-contain"/>:<div className="h-24 flex items-center justify-center text-slate-500">Page {page}</div>}
          <span>Page {page}{pages.includes(page)&&!single?' · '+(pages.indexOf(page)+1):''}</span>
        </button>)}
      </div>
      <div className="text-xs">{pages.length} selected. Click to toggle; Shift-click selects a range.</div>
      {message&&<p role="status" className="text-xs text-amber-700">{message}</p>}
    </div>}
  </div>;
}
