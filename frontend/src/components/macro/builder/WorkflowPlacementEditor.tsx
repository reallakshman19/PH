import { rebuildWorkflowCallout } from '@/core/macro/psIsonote/professional/workflowCalloutDraft';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { PdfRendererAdapter, type ThumbnailRenderResource, type PdfDocumentLease } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { useSessionStore } from '@/core/session/store';
import { capturePlacement, placementPreview, type PlacementViewport, type PdfPlacement, type ViewPoint } from '@/core/macro/placementCoordinates';
import type { MacroStep } from '@/core/macro/types';

type PlacementStep=Extract<MacroStep,{op:'draw_text_on_pages'|'insert_image'|'adjust_image'|'draw_redaction_box'|'place_rich_textbox'|'place_table'|'place_professional_callout'}>;
interface Preview { url:string; viewport:PlacementViewport; pageHeight:number }
export function WorkflowPlacementEditor({step,onChange}:{step:PlacementStep;onChange:(patch:Partial<MacroStep>)=>void}) {
  const bytes=useSessionStore(s=>s.workingBytes);
  const count=useSessionStore(s=>s.pageCount);
  const currentPage=useSessionStore(s=>s.viewState.currentPage);
  const [open,setOpen]=useState(false);
  const [page,setPage]=useState(currentPage);
  const [preview,setPreview]=useState<Preview>();
  const [message,setMessage]=useState('');
  const [drag,setDrag]=useState<{start:ViewPoint;end:ViewPoint}>();
  const origin=useRef<ViewPoint|undefined>(undefined);
  const pageNumber=Math.max(1,Math.min(page,count));
  const [calloutPart,setCalloutPart]=useState<'target'|'box'>('target');
  const pointOnly=step.op==='draw_text_on_pages'||(step.op==='place_professional_callout'&&calloutPart==='target');
  useEffect(()=>{
    if(!open||!bytes||count<1)return;
    const controller=new AbortController();
    let resource:ThumbnailRenderResource|undefined;
    let lease:PdfDocumentLease|undefined;
    void (async()=>{
      await Promise.resolve();
      if(controller.signal.aborted)return;
      setPreview(undefined);setMessage('');
      try{
        lease=await PdfRendererAdapter.acquireDocument(bytes);
        if(controller.signal.aborted)return;
        const source=await lease.doc.getPage(pageNumber);
        const size=await PdfEditAdapter.getPageSize(bytes,pageNumber-1,{signal:controller.signal});
        resource=await PdfRendererAdapter.renderThumbnailResource(source,controller.signal,500);
        if(controller.signal.aborted){resource.dispose();return;}
        setPreview({url:resource.imageUrl,viewport:source.getViewport({scale:1}),pageHeight:size.height});
      }catch(error){if(!controller.signal.aborted)setMessage('Preview unavailable; numeric placement remains available. '+String(error));}
      finally{await lease?.release();}
    })();
    return()=>{controller.abort();resource?.dispose();origin.current=undefined;};
  },[open,bytes,count,pageNumber]);
  function point(event:PointerEvent<HTMLDivElement>):ViewPoint {
    const rect=event.currentTarget.getBoundingClientRect();
    return{x:Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width)),y:Math.max(0,Math.min(1,(event.clientY-rect.top)/rect.height))};
  }
  function finish(event:PointerEvent<HTMLDivElement>){
    const start=origin.current;
    origin.current=undefined;setDrag(undefined);
    if(!preview||!start)return;
    if(step.op==='place_professional_callout'){
      const end=point(event),w=preview.viewport.width,h=preview.viewport.height;
      try{
        const callout=calloutPart==='target'?rebuildWorkflowCallout(step.callout,{targetPoint:{x:end.x*w,y:end.y*h}}):rebuildWorkflowCallout(step.callout,{box:{...step.callout.box,x:Math.min(start.x,end.x)*w,y:Math.min(start.y,end.y)*h,width:Math.max(20,Math.abs(end.x-start.x)*w)}});
        onChange({callout,width:callout.box.width});setMessage('');
      }catch(error){setMessage(String(error));}
      return;
    }
    const result=capturePlacement(preview.viewport,preview.pageHeight,start,point(event),pointOnly);
    if(!pointOnly&&((result.width??0)<1||(result.height??0)<1)){setMessage('Drag a rectangle or enter numeric dimensions.');return;}
    setMessage('');
    const round=(value:number)=>Math.round(value*100)/100;
    const rounded:PdfPlacement={x:round(result.x),y:round(result.y),...(result.width!==undefined?{width:round(result.width)}:{}),...(result.height!==undefined?{height:round(result.height)}:{})};
    onChange(pointOnly?{x:rounded.x,y:rounded.y,align:'left'}:step.op==='place_table'?{x:rounded.x,y:rounded.y,width:rounded.width}:{...rounded});
  }
  const geometry:PdfPlacement=step.op==='place_professional_callout'?step.callout.box:{x:step.x,y:step.y,...('width'in step?{width:step.width,height:'height'in step?step.height:undefined}:{})};
  const calloutMark=preview&&step.op==='place_professional_callout'?(()=>{const r=calloutPart==='target'?{...step.callout.targetPoint,width:0,height:0}:step.callout.box;return {start:{x:r.x/preview.viewport.width,y:r.y/preview.viewport.height},end:{x:(r.x+r.width)/preview.viewport.width,y:(r.y+r.height)/preview.viewport.height}};})():undefined;
  const mark=drag??calloutMark??(preview?placementPreview(preview.viewport,preview.pageHeight,geometry,pointOnly):undefined);
  return <section className="space-y-2" aria-label="Visual placement">
    <button type="button" className="macro-builder-btn" onClick={()=>setOpen(v=>!v)}>{open?'Hide placement preview':'Choose placement on PDF'}</button>
    {open&&<div className="border rounded p-2 space-y-2">
      <p className="text-xs">Preview uses the currently open PDF, not the result of earlier workflow steps. Coordinates are PDF points. {pointOnly?'Click the text baseline (left alignment).':step.op==='place_table'?'Drag to set table position and width; height follows the table layout.':'Drag the unrotated content rectangle; rotation is applied separately.'}</p>
      {step.op==='place_professional_callout'&&<label className="text-xs">Place <select value={calloutPart} onChange={e=>setCalloutPart(e.currentTarget.value as 'target'|'box')}><option value="target">Arrow target (click)</option><option value="box">Callout box (drag)</option></select></label>}
      {count>0?<label className="text-xs">Reference page <input type="number" min={1} max={count} value={pageNumber} onChange={e=>setPage(Number(e.currentTarget.value)||1)}/></label>:<p className="text-xs">Open a PDF for visual placement or use the numeric fields.</p>}
      {preview&&<div className="relative touch-none select-none cursor-crosshair mx-auto" style={{maxWidth:500,width:'100%',aspectRatio:preview.viewport.width/preview.viewport.height}}
        onPointerDown={event=>{if(event.button!==0)return;const p=point(event);origin.current=p;event.currentTarget.setPointerCapture(event.pointerId);setDrag({start:p,end:p});}}
        onPointerMove={event=>{if(origin.current)setDrag({start:origin.current,end:point(event)});}}
        onPointerUp={finish} onPointerCancel={()=>{origin.current=undefined;setDrag(undefined);}}>
        <img draggable={false} src={preview.url} alt={'Placement reference page '+pageNumber} className="absolute inset-0 w-full h-full pointer-events-none"/>
        {mark&&<div className="absolute pointer-events-none border-2 border-blue-600 bg-blue-300/30" style={{
          left:Math.min(mark.start.x,mark.end.x)*100+'%',top:Math.min(mark.start.y,mark.end.y)*100+'%',
          width:pointOnly?8:Math.abs(mark.start.x-mark.end.x)*100+'%',height:pointOnly?8:Math.abs(mark.start.y-mark.end.y)*100+'%'
        }}/>}
      </div>}
      {message&&<p role="status" className="text-xs text-amber-700">{message}</p>}
    </div>}
  </section>;
}
