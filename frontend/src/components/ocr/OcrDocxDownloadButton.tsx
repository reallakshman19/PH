import React from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { downloadBlob } from '@/core/document/download';
import type { OcrDocumentResult } from '@/core/ocr/types';
import type { OcrDocxSourceOptions } from '@/core/ocr/export/ocrDocxSourceImages';

/** Existing structured export surface; same Writer serializer, no converter
 * workspace. The component key tracks the source; stale output is discarded. */
export function OcrDocxDownloadButton({result,title,disabled,partial,onStatus,source}:{
 result:OcrDocumentResult|null;title?:string|null;disabled:boolean;partial:boolean;onStatus:(message:string)=>void;source?:OcrDocxSourceOptions;
}){
 const [busy,setBusy]=React.useState(false);
 const [preserveSourcePageGeometry,setPreserveSourcePageGeometry]=React.useState(false);
 const [reflowContinuedTables,setReflowContinuedTables]=React.useState(false);
 const active=React.useRef<AbortController|null>(null);
 React.useEffect(()=>()=>{active.current?.abort();},[result,source?.pdfBytes,source?.pageGraph,source?.sourceFingerprintMismatch]);
 const download=async()=>{
  if(!result||busy)return;
  const controller=new AbortController();active.current=controller;setBusy(true);
  try{
   const {exportOcrDocumentDocx}=await import('@/core/ocr/export/exportOcrDocumentDocx');
   const name=(title??'document').replace(/\.pdf$/i,'');
   const output=await exportOcrDocumentDocx(result,name,{...source,preserveSourcePageGeometry,reflowContinuedTables,signal:controller.signal});
   if(controller.signal.aborted)return;
   if(!output.bytes.length){onStatus('Word export produced no file. '+output.diagnostics.map(d=>d.message).join(' '));return;}
   downloadBlob(new Blob([output.bytes.slice()],{type:output.mimeType}),name+(partial||output.fatal?'-partial':'')+'.docx');
   onStatus((output.fatal?'Downloaded partial Word document (':'Downloaded Word document (')+output.sourcePageCount+' source pages). '+[...output.warnings,...output.diagnostics.filter(d=>d.level!=='info').map(d=>d.message)].join(' '));
  }catch(error){if(!controller.signal.aborted)onStatus('Word export failed: '+String(error));}
  finally{if(active.current===controller){active.current=null;setBusy(false);}}
 };
 return <div className="flex flex-wrap items-center gap-2">
 <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={preserveSourcePageGeometry} onChange={e=>{setPreserveSourcePageGeometry(e.target.checked);if(e.target.checked)setReflowContinuedTables(false);}} disabled={busy}/> Preserve source page sizes</label>
 <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={reflowContinuedTables} onChange={e=>{setReflowContinuedTables(e.target.checked);if(e.target.checked)setPreserveSourcePageGeometry(false);}} disabled={busy}/> Reflow explicitly continued tables</label>
 <Button variant="secondary" size="sm" disabled={disabled||busy||!result} onClick={()=>void download()} data-testid="ocr-export-docx-btn">
  <Download className="h-3.5 w-3.5 mr-1"/>{busy?'Building Word...':'Download '+(partial?'partial ':'')+'DOCX'}
 </Button>
 {busy&&<Button variant="secondary" size="sm" onClick={()=>{active.current?.abort();onStatus('Word export cancelled. Source remains unchanged.');}}>Cancel Word export</Button>}
 </div>;
}
