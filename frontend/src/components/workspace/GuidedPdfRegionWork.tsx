import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { pdfEnggLabels, type PdfEnggTool } from '@/components/shell/EnggTools';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { fitsSourcePage, type SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import type { GuidedCrop } from './GuidedPdfCanvas';

const Mto=lazy(async()=>({default:(await import('./GuidedPdfMto')).GuidedPdfMto}));
const Ocr=lazy(async()=>({default:(await import('./GuidedPdfOcr')).GuidedPdfOcr}));
const Chart=lazy(async()=>({default:(await import('./GuidedPdfChart')).GuidedPdfChart}));
type RegionTool=Exclude<PdfEnggTool, 'canvas'>;
const btn='rounded border px-3 py-2 text-sm dark:border-slate-700';

export function GuidedPdfRegionWork({tool,pdf,owner,crop,onBack,onRedraw,onHandoff}:{
  tool:RegionTool;pdf:PDFDocumentProxy;owner:DocumentMutationOwner;crop:GuidedCrop;
  onBack:()=>void;onRedraw:()=>void;onHandoff:()=>void;
}) {
  const [page,setPage]=useState<PDFPageProxy>();
  const [error,setError]=useState('');
  const pendingBack=useRef<HTMLButtonElement>(null);
  const workspace=useRef<HTMLElement>(null);
  const label=pdfEnggLabels[tool];
  const [region]=useState<SourceRegion>(()=>({
    ...crop,id:'region-'+crypto.randomUUID(),name:label+' · Page '+crop.pageNumber,
    view:'unknown',scale:'unknown',lines:'unknown',
    recognition:{purpose:tool==='mto'?'material-table':'text-notes'},
  }));
  useEffect(()=>{
    let active=true;
    void pdf.getPage(crop.pageNumber).then(p=>{
      if(!active||!isDocumentMutationOwnerCurrent(owner))return;
      const {width,height}=p.getViewport({scale:1});
      if(!fitsSourcePage(crop.rect,width,height)){setError('The selected area no longer fits the source page.');return;}
      setPage(p);
    }).catch(()=>{
      if(active&&isDocumentMutationOwnerCurrent(owner))setError('The selected page could not be opened.');
    });
    return()=>{active=false;};
  },[pdf,owner,crop]);
  useEffect(()=>{
    if(page)workspace.current?.focus({preventScroll:true});
    else pendingBack.current?.focus({preventScroll:true});
  },[page]);
  const loading=<section className="p-4">
    <div className="flex flex-wrap items-center gap-2">
      <button ref={pendingBack} className={btn} type="button" onClick={onBack}>Back to PDF</button>
      {error&&<button className={btn} type="button" onClick={onRedraw}>Redraw region</button>}
    </div>
    {error?<p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{error}</p>
      :<p role="status" className="mt-2 text-sm">Opening {label}…</p>}
  </section>;
  return <section ref={workspace} tabIndex={-1} aria-label={label+' workspace'} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white dark:bg-slate-950">
    <ErrorBoundary zone={label}>
      <Suspense fallback={loading}>
        {!page?loading:tool==='chart'
          ? <Chart page={page} owner={owner} source={region} onBack={onBack} onRedraw={onRedraw}/>
          :tool==='mto'
          ? <Mto document={pdf} page={page} owner={owner} region={region} onBack={onBack} onRedraw={onRedraw} onHandoff={onHandoff}/>
          : <Ocr document={pdf} page={page} owner={owner} region={region} onBack={onBack} onRedraw={onRedraw} onHandoff={onHandoff}/>}
      </Suspense>
    </ErrorBoundary>
  </section>;
}
