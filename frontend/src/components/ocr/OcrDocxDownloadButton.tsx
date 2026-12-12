import React from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import {downloadOcrDocx,useOcrWordOptions,chooseOcrWordOption,chooseWordLayout} from '@/core/ocr/export/downloadOcrDocx';
import {captureDocumentMutationOwner,isDocumentMutationOwnerCurrent} from '@/core/session/mutationOwner';
import type { OcrDocumentResult } from '@/core/ocr/types';
import type { OcrDocxSourceOptions } from '@/core/ocr/export/ocrDocxSourceImages';

/** Existing structured export surface; same Writer serializer, no converter
 * workspace. The component key tracks the source; stale output is discarded. */
export function OcrDocxDownloadButton({result,title,disabled,partial,onStatus,source}:{
 result:OcrDocumentResult|null;title?:string|null;disabled:boolean;partial:boolean;onStatus:(message:string)=>void;source?:OcrDocxSourceOptions;
}){
 const [busy,setBusy]=React.useState(false);
 const layoutId=React.useId();
 const {preserveSourcePageGeometry,reflowContinuedTables,deduplicateImageText,continuationCaptionsOutsideTable,downloadReceipt}=useOcrWordOptions();
 const active=React.useRef<AbortController|null>(null);
 React.useEffect(()=>()=>{active.current?.abort();},[result,source?.pdfBytes,source?.pageGraph,source?.sourceFingerprintMismatch]);
 const download=async()=>{
  if(!result||busy)return;
  const controller=new AbortController();active.current=controller;setBusy(true);
  try{
   const owner=captureDocumentMutationOwner();
   const status=await downloadOcrDocx({result,title,partial,source:{...source,preserveSourcePageGeometry,reflowContinuedTables,deduplicateImageText,continuationCaptionsOutsideTable,downloadReceipt,entryPoint:'ocr-download'},signal:controller.signal,isCurrent:()=>isDocumentMutationOwnerCurrent(owner)});
   if(status)onStatus(status);
  }catch(error){if(!controller.signal.aborted)onStatus('Word export failed: '+String(error));}
  finally{if(active.current===controller){active.current=null;setBusy(false);}}
 };
 return <div className="flex flex-wrap items-center gap-2">
 <fieldset className="w-full min-w-0 rounded border border-current/20 p-2 text-xs" disabled={busy} data-testid="ocr-word-layout">
  <legend className="px-1 font-medium">Word layout</legend>
  <label className="flex cursor-pointer items-start gap-2 py-1">
   <input type="radio" name={layoutId} value="source-layout" checked={preserveSourcePageGeometry} onChange={()=>chooseWordLayout('source-layout')} aria-label="Source layout" className="mt-0.5"/>
   <span><span className="font-medium">Source layout</span><span className="block opacity-75">Preserve source page sizes, tables and positioning.</span></span>
  </label>
  <label className="flex cursor-pointer items-start gap-2 py-1">
   <input type="radio" name={layoutId} value="natural-flow" checked={!preserveSourcePageGeometry} onChange={()=>chooseWordLayout('natural-flow')} aria-label="Natural flow" className="mt-0.5"/>
   <span><span className="font-medium">Natural flow</span><span className="block opacity-75">Editable paragraphs, flexible tables and pagination.</span></span>
  </label>
 </fieldset>
 <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={reflowContinuedTables} onChange={e=>chooseOcrWordOption('reflowContinuedTables',e.target.checked)} disabled={busy}/> Reflow explicitly continued tables</label>
 {reflowContinuedTables&&<label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={continuationCaptionsOutsideTable} onChange={e=>chooseOcrWordOption('continuationCaptionsOutsideTable',e.target.checked)} disabled={busy}/> Keep continuation captions before joined table (not data rows)</label>}
 <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={deduplicateImageText} onChange={e=>chooseOcrWordOption('deduplicateImageText',e.target.checked)} disabled={busy||!preserveSourcePageGeometry}/> Keep image-owned text in image only (editable in OCR review)</label>
 <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={downloadReceipt} onChange={e=>chooseOcrWordOption('downloadReceipt',e.target.checked)} disabled={busy}/> Download export receipt (JSON)</label>
 <Button variant="secondary" size="sm" disabled={disabled||busy||!result} onClick={()=>void download()} data-testid="ocr-export-docx-btn">
  <Download className="h-3.5 w-3.5 mr-1"/>{busy?'Building Word...':'Download '+(partial?'partial ':'')+'DOCX'}
 </Button>
 {busy&&<Button variant="secondary" size="sm" onClick={()=>{active.current?.abort();onStatus('Word export cancelled. Source remains unchanged.');}}>Cancel Word export</Button>}
 </div>;
}
