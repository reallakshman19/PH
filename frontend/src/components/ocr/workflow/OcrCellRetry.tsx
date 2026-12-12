import React from 'react';
import {Button} from '@/components/ui/Button';
import type {OcrTableBlock} from '@/core/ocr/types';
import {retryableSourceCells,cellRetryReading,isCurrentRetryCell} from '@/core/ocr/ocrCellRetry';
import {captureDocumentMutationOwner,isDocumentMutationOwnerCurrent} from '@/core/session/mutationOwner';
import {useOcrStore} from '@/core/ocr/ocrStore';
import {getOcrProcessingPolicy} from '@/core/ocr/ocrProcessingPreferences';
import {planOcrArea} from '@/core/ocr/ocrAreaProcessing';
import {createOcrRegion} from '@/core/ocr/ocrRegionModel';
import {loadPdfDocumentForOcrRasterizer,rasterizePdfPageForOcr,rasterizedPdfPageToOcrEnginePageInput} from '@/core/ocr/pdfPageRasterizer';
import {runOcrRegion} from '@/core/ocr/ocrRegionRunner';
import {NativeReadingCrop} from './NativeReadingCrop';
import {REGION_SEGMENTATION_CHOICES,resolveRegionSegmentation} from '@/core/ocr/engines/tesseractPsmStrategy';

export function OcrCellRetry({table,pdfBytes,documentFingerprint,onUse}:{table:OcrTableBlock;pdfBytes:Uint8Array;documentFingerprint:string;onUse:(cellId:string,text:string)=>void}){
 const cells=React.useMemo(()=>table.pageIndex===undefined?[]:retryableSourceCells(table),[table]);
 const [selected,setSelected]=React.useState('');
 const [segmentation,setSegmentation]=React.useState('');
 const engineId=useOcrStore(s=>s.engineId);
 const cell=cells.find(c=>c.cell.id===selected)?.cell;
 type Attempt={table:OcrTableBlock;bytes:Uint8Array;id:string;owner:ReturnType<typeof captureDocumentMutationOwner>;pending:boolean;text?:string;engine?:string;segmentation?:string;message?:string};
 const [attempt,setAttempt]=React.useState<Attempt|null>(null);
 const controller=React.useRef<AbortController|null>(null);
 React.useEffect(()=>()=>controller.current?.abort(),[table,pdfBytes,documentFingerprint,selected]);
 const active=attempt?.table===table&&attempt.bytes===pdfBytes&&attempt.id===selected&&isDocumentMutationOwnerCurrent(attempt.owner)?attempt:null;
 const retry=async()=>{
  if(!cell||table.pageIndex===undefined)return;
  controller.current?.abort();
  const request=new AbortController();controller.current=request;
  const owner=captureDocumentMutationOwner(),policy=getOcrProcessingPolicy();
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(policy.timeoutMs)]);
  const state=useOcrStore.getState();
  const current=()=>!request.signal.aborted&&controller.current===request&&isDocumentMutationOwnerCurrent(owner)&&!useOcrStore.getState().sourceFingerprintMismatch&&isCurrentRetryCell(useOcrStore.getState().correctedResult,documentFingerprint,table,cell.id);
  if(!current()){setAttempt({table,bytes:pdfBytes,id:cell.id,owner,pending:false,message:'Source cell changed. Select it again before retrying.'});return;}
  const base={table,bytes:pdfBytes,id:cell.id,owner};
  setAttempt({...base,pending:true});
  let doc:Awaited<ReturnType<typeof loadPdfDocumentForOcrRasterizer>>|undefined;
  try{
   const region=createOcrRegion({id:cell.id,documentFingerprint,pageIndex:table.pageIndex,pageId:table.pageId,bbox:cell.bbox,mode:'text',geometryProvenance:'pdf-user-space-v2',imageCleanup:'page-settings'});
   const plan=planOcrArea(region,policy,state.profileId);
   doc=await loadPdfDocumentForOcrRasterizer(pdfBytes);
   signal.throwIfAborted();if(!current())return;
   const crop=await rasterizePdfPageForOcr({document:doc,pageIndex:region.pageIndex,region:region.bbox,...plan.raster,mimeType:'image/png',suppressAnnotations:true,forceOcr:true,signal});
   const mode=state.engineId==='tesseract-js'?resolveRegionSegmentation(segmentation,true):undefined;
   const run=await runOcrRegion({documentFingerprint,region,page:rasterizedPdfPageToOcrEnginePageInput(crop),engineId:state.engineId,profileId:'region-only',recognition:{...plan.recognition,...(mode?{regionSegmentation:mode,multiPass:false}:{})},signal});
   if(!current()){if(!request.signal.aborted&&controller.current===request)setAttempt({...base,pending:false,message:'Source cell changed during recognition. No reading applied.'});return;}
   const text=cellRetryReading(run.pageResult,region.bbox,table);
   setAttempt({...base,pending:false,text,engine:run.documentResult.engineId,segmentation:mode?REGION_SEGMENTATION_CHOICES.find(c=>c.value===mode)?.label:undefined,message:text?'Compare the reading with visible source pixels before using it.':'No complete positioned reading found. Existing cell is unchanged.'});
  }catch(error){if(current())setAttempt({...base,pending:false,message:'Cell retry unavailable: '+String(error)});}
  finally{await doc?.destroy?.().catch(()=>undefined);}
 };
 if(!cells.length)return null;
 return <details className="mt-2 rounded border p-2 text-xs" data-testid="ocr-cell-retry">
  <summary className="cursor-pointer font-medium">Re-read individual source cell</summary>
  <label className="mt-2 block">Physical source cell
   <select className="block w-full rounded border bg-transparent p-1" value={selected} onChange={e=>{controller.current?.abort();setSelected(e.target.value);setAttempt(null);}}>
    <option value="">Select cell</option>
    {cells.map(({cell,label})=><option key={cell.id} value={cell.id}>{label} — {cell.text||'(unread / blank)'}</option>)}
   </select>
  </label>
  {cell&&<>
   <NativeReadingCrop pdfBytes={pdfBytes} pageIndex={table.pageIndex??0} rect={cell.bbox}/>
   {engineId==='tesseract-js'&&<label className="mt-2 block">Cell text segmentation
    <select className="block w-full rounded border bg-transparent p-1" value={segmentation} disabled={active?.pending} onChange={e=>{setSegmentation(e.target.value);setAttempt(null);}}>
     <option value="">Use existing OCR geometry policy</option>
     {REGION_SEGMENTATION_CHOICES.map(choice=><option key={choice.value} value={choice.value}>{choice.label}</option>)}
    </select>
   </label>}
   <Button type="button" size="sm" variant="secondary" disabled={active?.pending} onClick={()=>void retry()}>{active?.pending?'Reading…':'Re-read selected cell'}</Button>
   {active?.pending&&<Button type="button" size="sm" variant="secondary" onClick={()=>{controller.current?.abort();setAttempt(null);}}>Cancel</Button>}
   {active?.message&&<p role="status">{active.message}</p>}
   {active?.text&&<div className="mt-2 space-y-1">
    <p className="whitespace-pre-wrap break-words" data-testid="ocr-cell-retry-reading">{active.text}</p>
    <p>Engine: {active.engine}{active.segmentation?' · '+active.segmentation:''}</p>
    <Button type="button" size="sm" onClick={()=>{if(isDocumentMutationOwnerCurrent(active.owner)&&!useOcrStore.getState().sourceFingerprintMismatch&&isCurrentRetryCell(useOcrStore.getState().correctedResult,documentFingerprint,table,cell.id)){onUse(cell.id,active.text!);setAttempt(null);}}}>Use in table draft</Button>
   </div>}
  </>}
 </details>;
}
