import React from 'react';
import type {OcrDocumentResult} from '@/core/ocr/types';
import {listNativeReadingReviewTargets} from '@/core/ocr/nativeStoredReadingRefs';
import {NativeReadingCrop} from './NativeReadingCrop';

type Target=ReturnType<typeof listNativeReadingReviewTargets>[number];
/** Advisory review of source custody; the visible PDF remains the authority
 * for correction. No stored but unpainted literal is restored automatically. */
export function NativeReadingReviewPanel({result,onInspect,pdfBytes}:{result:OcrDocumentResult;onInspect:(target:Target)=>void;pdfBytes?:Uint8Array|null}){
 const targets=React.useMemo(()=>listNativeReadingReviewTargets(result),[result]);
 const [selection,setSelection]=React.useState<{fingerprint:string;page:number}|null>(null);
 const [inspection,setInspection]=React.useState<{result:OcrDocumentResult;key:string}|null>(null);
 const selected=inspection?.result===result?targets.find(t=>t.key===inspection.key):undefined;
 const pages=[...new Set(targets.map(target=>target.pageIndex))].sort((a,b)=>a-b);
 const page=selection?.fingerprint===result.documentFingerprint&&pages.includes(selection.page)?selection.page:pages[0];
 if(!targets.length)return null;
 return <details className="rounded border border-slate-300 p-2 text-xs dark:border-slate-700" data-testid="native-reading-review">
  <summary className="cursor-pointer font-medium">Source visibility review ({targets.length} locations)</summary>
  <p className="my-2">These locations retain original PDF references but some stored runs lack visible paint evidence. Inspect the original page and correct editable cells manually where justified. Non-visible readings are not automatically included in Word.</p>
  <label className="block">Source page <select aria-label="Source visibility review page" value={page} className="rounded border bg-transparent p-1" onChange={event=>setSelection({fingerprint:result.documentFingerprint,page:Number(event.target.value)})}>
   {pages.map(index=><option key={index} value={index}>{index+1} ({targets.filter(t=>t.pageIndex===index).length})</option>)}
  </select></label>
  <div className="mt-2 max-h-48 space-y-1 overflow-y-auto">
   {targets.filter(t=>t.pageIndex===page).map((target,index)=><button type="button" key={target.key} className="block w-full rounded border px-2 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800" onClick={()=>{setInspection({result,key:target.key});onInspect(target);}}>
    {target.ref.cellId?'Table cell':'Text region'} {index+1} · {target.ref.suppressedRunIds.length} disputed source run(s) — inspect
   </button>)}
  </div>
  {selected&&selected.pageIndex===page&&(pdfBytes?<NativeReadingCrop key={selected.key} pdfBytes={pdfBytes} pageIndex={selected.pageIndex} rect={selected.ref.ownerRect}/>:<p>Matching source PDF unavailable; inspect the current page in the viewer.</p>)}
 </details>;
}
