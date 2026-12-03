import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { SourceRegion, SourceRegionOcrProfile } from '@/core/engineering-workspace/sourceRegions';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { invertAffineMatrix } from '@/core/cad-geometry/matrix';
import type { GuidedRegionOcrResult } from '@/core/ocr/guidedRegionOcr';
import { requiresRegionWordReview } from '@/core/ocr/guidedRegionGeometry';
import { guidedTableCellNeedsReview } from '@/core/ocr/guidedRegionBatch';
import { projectRectWithAffineTransform } from '@/core/ocr/ocrViewportGeometry';
import type { PdfRect } from '@/core/ocr/types';

export const guidedOcrLabels:Record<SourceRegionOcrProfile,string>={
  'clean-text':'Clean text', 'low-contrast':'Low contrast', 'ruled-table':'Ruled table',
};
const button='rounded border px-2 py-1 disabled:opacity-50';

export function GuidedRegionOcr({document,page,region,owner,onBack,initialResult,onOpenInOcrPane,backLabel='Back to Source Regions'}:{
  document:PDFDocumentProxy;page:PDFPageProxy;region:SourceRegion;owner:DocumentMutationOwner;onBack:()=>void;
  initialResult?:GuidedRegionOcrResult;onOpenInOcrPane?:(result:GuidedRegionOcrResult)=>void;backLabel?:string;
}) {
  const active=useRef<AbortController|null>(null);
  const pendingStart=useRef<number|undefined>(undefined);
  const heading=useRef<HTMLHeadingElement>(null);
  const [result,setResult]=useState<GuidedRegionOcrResult|undefined>(initialResult);
  const [busy,setBusy]=useState(!initialResult);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const run = useCallback(async () => {
    if(active.current||!isDocumentMutationOwnerCurrent(owner))return;
    const controller=new AbortController();active.current=controller;
    setBusy(true);setResult(undefined);setError('');setNotice('');
    try {
      const {reviewGuidedOcrRegion}=await import('@/core/ocr/guidedRegionOcr');
      controller.signal.throwIfAborted();
      const draft=await reviewGuidedOcrRegion({document,page,region,owner,signal:controller.signal});
      if(!controller.signal.aborted&&isDocumentMutationOwnerCurrent(owner))setResult(draft);
    } catch(reason) {
      if(!controller.signal.aborted&&isDocumentMutationOwnerCurrent(owner))setError(reason instanceof DOMException&&reason.name==='TimeoutError'
        ? 'Region OCR timed out. Try again or mark a smaller rectangle.'
        : reason instanceof Error ? reason.message : 'Region OCR did not finish.');
    } finally {
      if(active.current===controller){active.current=null;setBusy(false);}
    }
  },[document,page,region,owner]);
  useEffect(()=>{
    heading.current?.focus({preventScroll:true});
    pendingStart.current=initialResult ? undefined : window.setTimeout(()=>{
      pendingStart.current=undefined;
      void run();
    },0);
    return ()=>{
      window.clearTimeout(pendingStart.current);pendingStart.current=undefined;
      active.current?.abort();active.current=null;
    };
  },[initialResult,run]);

  const profile=region.ocrProfile??'clean-text';
  return <section aria-label="Source region OCR review" className="flex min-h-0 flex-1 flex-col overflow-auto p-3 text-xs">
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <button className={button} type="button" onClick={onBack}>{backLabel}</button>
      <h4 ref={heading} tabIndex={-1} className="font-semibold">{region.name} · {guidedOcrLabels[profile]}</h4>
    </div>
    <p>Page {region.pageNumber} · This is a temporary result from the marked rectangle. It will not be added to the PDF or saved with the project.</p>
    <div className="my-2 flex items-center gap-2">
      {!busy&&!result&&onOpenInOcrPane&&<button type="button" className={button} onClick={()=>void run()}>
        Retry recognition
      </button>}
      {result&&onOpenInOcrPane&&<button type="button" className={button} onClick={()=>{
        if(isDocumentMutationOwnerCurrent(owner))onOpenInOcrPane(result);
      }}>Open result in OCR pane</button>}
      {busy&&<button type="button" className={button} onClick={()=>{
        window.clearTimeout(pendingStart.current);pendingStart.current=undefined;
        active.current?.abort();active.current=null;setBusy(false);setNotice('Region OCR cancelled.');
      }}>Cancel OCR</button>}
    </div>
    {busy&&<p role="status">Reading the selected crop…</p>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {result&&<GuidedRegionOcrResultView result={result} canCopy={()=>isDocumentMutationOwnerCurrent(owner)}/>}
  </section>;
}

export function GuidedRegionOcrResultView({result,canCopy}:{
  result:GuidedRegionOcrResult; canCopy?:()=>boolean;
}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const [highlight,setHighlight]=useState<PdfRect|null>(null);
  const [cropError,setCropError]=useState('');
  const [copyNotice,setCopyNotice]=useState('');
  useEffect(()=>{
    let done=false;
    void createImageBitmap(new Blob([result.sourceImage.slice().buffer],{type:'image/png'})).then(bitmap=>{
      try{if(!done)canvas.current?.getContext('2d')?.drawImage(bitmap,0,0);}
      finally{bitmap.close();}
    }).catch(()=>{if(!done)setCropError('The original crop could not be displayed.');});
    return ()=>{done=true;};
  },[result]);
  const words=result.kind==='text'?result.words:[];
  const inReview=words.filter(requiresRegionWordReview);
  const previewText=words.slice(0,600).map((word,i)=>i===0?word.text:
    (word.lineId&&word.lineId!==words[i-1].lineId?'\n':' ')+word.text).join('');
  const copyText=async()=>{
    if(!canCopy?.())return;
    try {
      await navigator.clipboard.writeText(previewText);
      setCopyNotice('Preview text copied. Check it against the crop before using it.');
    } catch {
      setCopyNotice('Clipboard unavailable. Select and copy the preview text manually.');
    }
  };
  return <>
    {cropError&&<p role="alert">{cropError}</p>}
    <div className="grid gap-3 lg:grid-cols-2">
      <figure className="min-w-0">
        <figcaption className="font-semibold">Original crop (without PDF annotations)</figcaption>
        <div className="relative border bg-white">
          <canvas className="block h-auto w-full" ref={canvas} width={result.width} height={result.height}
            aria-label="Original OCR crop" />
          {highlight&&<svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full"
            viewBox={`0 0 ${result.width} ${result.height}`} preserveAspectRatio="none">
            <rect {...highlight} stroke="#b45309" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="#f59e0b55" />
          </svg>}
        </div>
      </figure>
      <div className="min-w-0">
        {result.kind==='text'&&<>
          <h4 className="font-semibold">{result.mode==='native'?'Native PDF text':result.mode==='mixed'?'Native PDF text and OCR':'OCR candidates'}</h4>
          {result.incomplete&&<p role="status">OCR was incomplete. Native source text is shown where available.</p>}
          {!words.length&&<p role="status">No text found inside this crop.</p>}
          {!!words.length&&<p className="whitespace-pre-wrap break-words" data-testid="guided-region-ocr-text">
            {previewText}
          </p>}
          {canCopy&&!!previewText&&!result.incomplete&&<button type="button" className={button} onClick={()=>void copyText()}>
            Copy preview text
          </button>}
          {copyNotice&&<p role="status">{copyNotice}</p>}
          {words.length>600&&<p>Showing the first 600 words. Mark a smaller region to review the rest.</p>}
          {!!inReview.length&&<>
            <h5 className="mt-2 font-semibold">Check numbers, units and low-confidence text</h5>
            <ul className="flex flex-wrap gap-1">
              {inReview.slice(0,100).map(word=><li key={word.id}>
                <button type="button" className={button} onClick={()=>{
                  const transform=result.pixelToPdf&&invertAffineMatrix([...result.pixelToPdf]);
                  setHighlight(transform?projectRectWithAffineTransform(word.bbox,transform):null);
                }}>{word.text} ({Math.round(word.confidence*100)}%)</button>
              </li>)}
            </ul>
            {inReview.length>100&&<p>Showing the first 100 flagged words.</p>}
          </>}
        </>}
        {result.kind==='table'&&<>
          <h4 className="font-semibold">Ruled table review</h4>
          {!result.table&&<p role="status">No reliable grid detected. Include the complete ruled table and its outer borders.</p>}
          {!result.table&&!!result.nativeWords.length&&<p>Native PDF text: {result.nativeWords.map(word=>word.text).join(' ')}</p>}
          {result.table&&<>
            {result.table.recognitionStatus!=='complete'&&<p role="status">Some OCR readings are unavailable. Check the original cells.</p>}
            <p>Select a cell to locate it in the crop. Compare numerical values and units with the source.</p>
            <div className="overflow-auto"><table className="w-full border-collapse" aria-label="Region table candidates"><tbody>
              {result.table.rows.map((row,i)=><tr key={row[0]?.id??i}>
                {row.map((cell,j)=>{
                  const native=result.nativeByCell.get(cell.id);
                  return <td key={cell.id} className="border align-top">
                    <button type="button" aria-label={`Row ${i+1}, column ${j+1}`} className="w-full p-1 text-left"
                      onClick={()=>setHighlight(cell.sourceRect)}>
                      {native&&<span className="block"><strong>PDF:</strong> {native}</span>}
                      {(!native||cell.text.trim()!==native.trim())&&<span className="block">OCR: {cell.text||'No reading'}</span>}
                      {guidedTableCellNeedsReview(cell,native)
                        &&<span className="block text-amber-700 dark:text-amber-300">Review</span>}
                    </button>
                  </td>;
                })}
              </tr>)}
            </tbody></table></div>
          </>}
        </>}
      </div>
    </div>
  </>;
}
