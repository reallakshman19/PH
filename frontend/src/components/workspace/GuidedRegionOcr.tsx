import { TableCsvActions } from '@/components/ui/TableCsvActions';
import { guidedRegionTableToWriter } from '@/core/ocr/guidedRegionTableToWriter';
import { tableRowsForCsv } from '@/core/writer-v2/table-pro/tableCsv';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { SourceRegion, SourceRegionOcrProfile } from '@/core/engineering-workspace/sourceRegions';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { invertAffineMatrix } from '@/core/cad-geometry/matrix';
import type { GuidedRegionOcrResult, GuidedRegionOcrSettings } from '@/core/ocr/guidedRegionOcr';
import { guidedCropBounds, requiresRegionWordReview } from '@/core/ocr/guidedRegionGeometry';
import { OCR_AREA_CLEANUP_LABELS } from '@/core/ocr/ocrAreaProcessing';
import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import { useCapabilities } from '@/hooks/useCapabilities';
import { PaddlePagePreviewPanel } from '@/components/ocr/PaddlePagePreviewPanel';
import EquationEditor from '@/components/ocr/EquationEditor';
import { renderToSvg } from '@/adapters/equation/MathJaxAdapter';
import { guidedTableCellNeedsReview } from '@/core/ocr/guidedRegionBatch';
import { projectRectWithAffineTransform } from '@/core/ocr/ocrViewportGeometry';
import { createOcrRegion } from '@/core/ocr/ocrRegionModel';
import type { PdfRect } from '@/core/ocr/types';

export const guidedOcrLabels:Record<SourceRegionOcrProfile,string>={
  'clean-text':'Text', 'low-contrast':'Text · Low contrast', 'ruled-table':'Ruled table', equation:'Equation',
};
const button='document-review-button rounded border px-2 py-1 disabled:opacity-50';

export function GuidedRegionOcr({document,page,region,owner,onBack,initialResult,initialLatex,initialSettings,onOpenInOcrPane,onRedraw,onChangeReading,allowTextCorrection=false,backLabel='Back to Source Regions'}:{
  document:PDFDocumentProxy;page:PDFPageProxy;region:SourceRegion;owner:DocumentMutationOwner;onBack:()=>void;
  initialResult?:GuidedRegionOcrResult;initialLatex?:string;initialSettings?:GuidedRegionOcrSettings;
  onRedraw?:()=>void;onChangeReading?:()=>void;allowTextCorrection?:boolean;
  onOpenInOcrPane?:(result:GuidedRegionOcrResult,initialLatex?:string,initialSettings?:GuidedRegionOcrSettings)=>void;backLabel?:string;
}) {
  const active=useRef<AbortController|null>(null);
  const mounted=useRef(true);
  useLayoutEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const pendingStart=useRef<number|undefined>(undefined);
  const heading=useRef<HTMLHeadingElement>(null);
  const capturedSettings=useRef<GuidedRegionOcrSettings|undefined>(initialSettings);
  const [result,setResult]=useState<GuidedRegionOcrResult|undefined>(initialResult);
  const [busy,setBusy]=useState(!initialResult);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const inserting=useRef(false);
  const [isInserting,setIsInserting]=useState(false);
  const [latex,setLatex]=useState(initialLatex??'');
  const profile=region.ocrProfile??'clean-text';
  const {mode:appMode}=useCapabilities();
  const paddleRegion=useMemo(()=>{
    if(appMode!=='preview'||profile==='ruled-table')return undefined;
    return {id:region.id,bbox:guidedCropBounds(page.getViewport({scale:1}),region.rect)};
  },[appMode,page,profile,region.id,region.rect]);
  const sourceCurrent=useCallback(()=>mounted.current&&isDocumentMutationOwnerCurrent(owner),[owner]);
  const loadSourcePdf=useCallback(async(signal:AbortSignal)=>{
    if(!sourceCurrent())throw new Error('The source PDF changed.');
    const bytes=await raceWithAbort(document.getData(),signal,'load original source PDF for PaddleOCR');
    if(!sourceCurrent())throw new Error('The source PDF changed.');
    return bytes;
  },[document,sourceCurrent]);
  const run = useCallback(async (comparePaddle=false) => {
    if(active.current||!sourceCurrent())return;
    const controller=new AbortController();active.current=controller;
    setBusy(true);setResult(undefined);setError('');setNotice('');
    try {
      const {getGuidedRegionOcrSettings,reviewGuidedOcrRegion}=await import('@/core/ocr/guidedRegionOcr');
      controller.signal.throwIfAborted();
      const settings=capturedSettings.current??=getGuidedRegionOcrSettings();
      const draft=await reviewGuidedOcrRegion({document,page,region,owner,signal:controller.signal,comparePaddle,settings});
      if(!controller.signal.aborted&&sourceCurrent())setResult(draft);
    } catch(reason) {
      if(!controller.signal.aborted&&sourceCurrent())setError(reason instanceof DOMException&&reason.name==='TimeoutError'
        ? 'Region OCR timed out. Try again or mark a smaller rectangle.'
        : reason instanceof Error ? reason.message : 'Region OCR did not finish.');
    } finally {
      if(active.current===controller){active.current=null;setBusy(false);}
    }
  },[document,page,region,owner,sourceCurrent]);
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

  const insertTable=async()=>{
    if(result?.kind!=='table'||inserting.current||!sourceCurrent())return;
    inserting.current=true;setIsInserting(true);setNotice('');
    try{
      const [{guidedRegionIntent},{insertOcrTableIntoCurrentWriter}]=await Promise.all([
        import('@/core/ocr/guidedRegionOcr'),import('@/core/ocr/ocrWriterBridge'),
      ]);
      const fingerprint=owner.session.documentKey;
      if(!fingerprint||!sourceCurrent())throw new Error('The source PDF changed.');
      const intent=guidedRegionIntent(region,guidedCropBounds(page.getViewport({scale:1}),region.rect),fingerprint);
      const {element,warnings}=guidedRegionTableToWriter(intent,result);
      const inserted=await insertOcrTableIntoCurrentWriter(element,sourceCurrent);
      if(sourceCurrent())setNotice(inserted.changed?'Table inserted into Writer. '+warnings.join(' '):inserted.reason);
    }catch(error){if(sourceCurrent())setNotice(error instanceof Error?error.message:String(error));}
    finally{inserting.current=false;if(mounted.current)setIsInserting(false);}
  };

  const leave=(action:()=>void)=>{
    mounted.current=false;
    window.clearTimeout(pendingStart.current);pendingStart.current=undefined;
    active.current?.abort();active.current=null;
    action();
  };

  return <section aria-label="Source region OCR review" className="document-review-surface @container flex min-h-0 min-w-0 flex-1 flex-col overflow-auto p-3 text-xs">
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <button className={button} type="button" onClick={()=>leave(onBack)}>{backLabel}</button>
      <h4 ref={heading} tabIndex={-1} className="font-semibold">{region.name} · {guidedOcrLabels[profile]}</h4>
      {onRedraw&&<button className={button} type="button" onClick={()=>leave(onRedraw)}>Redraw region</button>}
      {onChangeReading&&<button className={button} type="button" onClick={()=>leave(onChangeReading)}>Change reading type</button>}
    </div>
    <p>Source page {region.pageNumber} · Temporary preview of the marked area.</p>
    <div className="my-2 flex items-center gap-2">
      {!busy&&!result&&<button type="button" className={button} onClick={()=>void run()}>
        Retry recognition
      </button>}
      {result&&onOpenInOcrPane&&<button type="button" className={`${button} font-semibold`} onClick={()=>{
        if(sourceCurrent())leave(()=>onOpenInOcrPane(result,profile==='equation'?latex:undefined,capturedSettings.current));
      }}>Review this area in OCR</button>}
      {!busy&&result?.kind==='table'&&<button type="button" className={button} disabled={isInserting} onClick={()=>void insertTable()}>{isInserting?'Inserting…':'Insert Table'}</button>}
      {!busy&&result?.kind==='table'&&(result.nativeTableDirect||result.table&&result.table.comparisonStatus!=='complete')&&(
        <button type="button" className={button} onClick={()=>void run(true)}>Compare table cells with PaddleOCR</button>
      )}
      {busy&&<button type="button" className={button} onClick={()=>{
        window.clearTimeout(pendingStart.current);pendingStart.current=undefined;
        active.current?.abort();active.current=null;setBusy(false);setNotice('Region OCR cancelled.');
      }}>Cancel OCR</button>}
    </div>
    {!busy&&result?.kind==='table'&&result.nativeTables&&result.nativeTables.length>1&&<label>Detected tables ({result.nativeTables.length}) <select className="document-review-field rounded border p-1" aria-label="Detected table" value={result.nativeTable?.id} onChange={e=>{const table=result.nativeTables?.find(t=>t.id===e.target.value);if(table)setResult({...result,nativeTable:table});}}>{result.nativeTables.map((t,i)=><option key={t.id} value={t.id}>Table {i+1} — {t.rows.length} rows</option>)}</select></label>}
    {!busy&&result?.kind==='table'&&<TableCsvActions key={result.nativeTable?.id??region.id} name={region.name+'-p'+region.pageNumber+(result.nativeTables&&result.nativeTables.length>1?'-table-'+(result.nativeTables.findIndex(t=>t.id===result.nativeTable?.id)+1):'')}
      getSnapshot={() => {
        const fingerprint=owner.session.documentKey;
        if(!fingerprint||!sourceCurrent())return;
        // Reuse the table applied by Insert Table; no second recognition pass.
        const intent=createOcrRegion({id:region.id,documentFingerprint:fingerprint,pageIndex:region.pageNumber-1,
          bbox:guidedCropBounds(page.getViewport({scale:1}),region.rect),mode:'table',geometryProvenance:'pdf-user-space-v2'});
        const draft=guidedRegionTableToWriter(intent,result);
        if(!draft.element.tableData)return;
        const unresolvedIds='unresolvedIds' in draft ? draft.unresolvedIds : undefined;
        return {rows:tableRowsForCsv(draft.element.tableData,unresolvedIds),
          notice:(unresolvedIds?.size ? 'Unread cells are marked [unresolved]. ' : '')+
            'Check OCR candidates against the crop. '+draft.warnings.join(' ')};
      }} />}
    {busy&&<p role="status">Reading the selected crop…</p>}
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {result&&<GuidedRegionOcrResultView result={result} canCopy={sourceCurrent} allowTextCorrection={allowTextCorrection}
      latex={latex} onLatexChange={setLatex} />}
    {!busy&&paddleRegion&&isDocumentMutationOwnerCurrent(owner)&&(
      <PaddlePagePreviewPanel documentFingerprint={owner.session.documentKey??region.id} pageIndex={page.pageNumber-1}
        region={paddleRegion} loadPdfBytes={loadSourcePdf} isSourceCurrent={sourceCurrent} />
    )}
  </section>;
}

function GuidedEquationDraft({value,onChange}:{value?:string;onChange?:(latex:string)=>void}) {
  const [localValue,setLocalValue]=useState('');
  const latex=value??localValue;
  const [preview,setPreview]=useState<{latex:string;svg:string}|null>(null);
  useEffect(()=>{
    if(!latex.trim())return;
    let active=true;
    void renderToSvg(latex).then(svg=>{
      if(active)setPreview({latex,svg});
    }).catch(()=>{
      if(active)setPreview({latex,svg:''});
    });
    return ()=>{active=false;};
  },[latex]);
  return <div className="mt-2 space-y-2">
    <h5 className="font-semibold">Manual LaTeX review</h5>
    <p>Transcribe the equation from the original crop and check the rendered preview. This draft is temporary.</p>
    <EquationEditor initialValue="" value={latex} ariaLabel="Source equation LaTeX"
      onChange={onChange??setLocalValue} />
    {preview?.latex===latex&&(preview.svg
      ? <div aria-label="Source equation preview" dangerouslySetInnerHTML={{__html:preview.svg}} />
      : <p role="status">LaTeX preview unavailable.</p>)}
  </div>;
}

export function GuidedRegionOcrResultView({result,canCopy,latex,onLatexChange,allowTextCorrection=false}:{
  result:GuidedRegionOcrResult; canCopy?:()=>boolean; latex?:string; onLatexChange?:(latex:string)=>void;allowTextCorrection?:boolean;
}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const [highlight,setHighlight]=useState<PdfRect|null>(null);
  const [cropError,setCropError]=useState('');
  const [copyNotice,setCopyNotice]=useState('');
  const [review,setReview]=useState<{result:GuidedRegionOcrResult;text:string}>();
  const reviewedText=review?.result===result?review.text:undefined;
  const canDisplayCrop=typeof globalThis.createImageBitmap==='function';
  useEffect(()=>{
    if(!canDisplayCrop||typeof globalThis.createImageBitmap!=='function')return;
    let done=false;
    void globalThis.createImageBitmap(new Blob([result.sourceImage.slice().buffer],{type:'image/png'})).then(bitmap=>{
      try{if(!done)canvas.current?.getContext('2d')?.drawImage(bitmap,0,0);}
      finally{bitmap.close();}
    }).catch(()=>{if(!done)setCropError('The original crop could not be displayed.');});
    return ()=>{done=true;};
  },[canDisplayCrop,result]);
  const isEquation=result.processing?.content==='equation';
  const words=result.kind==='text'?result.words:[];
  const recognizer=result.processing?.recognizerId;
  const recognizerLabel=recognizer==='native-pdf'?'Native PDF text':recognizer==='tesseract-js'?'Tesseract.js OCR':
    recognizer==='verified-table'?'Verified table':recognizer==='native-table'?'Native PDF table':
    recognizer==='ocr-straight-rules'?'Printed grid + OCR':recognizer;
  const recoveredTable=result.kind==='table'?(result.nativeTable??result.recoveredTable):undefined;
  const recoveredColumnStarts=recoveredTable?[...new Set(recoveredTable.rows.flatMap(row=>row.cells.map(cell=>cell.bbox.x)))].sort((a,b)=>a-b):[];
  const recoveredToPdf=recoveredTable&&result.kind==='table'&&result.viewportTransform
    ?invertAffineMatrix([...result.viewportTransform]):undefined;
  const pdfToPixel=recoveredTable&&result.pixelToPdf?invertAffineMatrix([...result.pixelToPdf]):undefined;
  const inReview=words.filter(requiresRegionWordReview);
  const previewText=words.slice(0,600).map((word,i)=>i===0?word.text:
    (word.lineId&&word.lineId!==words[i-1].lineId?'\n':' ')+word.text).join('');
  const copyText=async()=>{
    if(!canCopy?.())return;
    try {
      await navigator.clipboard.writeText(reviewedText??previewText);
      setCopyNotice(reviewedText===undefined?'Preview text copied. Check it against the crop before using it.':'Reviewed text copied. The source OCR result has not changed.');
    } catch {
      setCopyNotice('Clipboard unavailable. Select and copy the preview text manually.');
    }
  };
  return <>
    {(cropError||!canDisplayCrop)&&<p role="alert">{cropError||'The original crop preview is unavailable in this browser.'}</p>}
    {result.processing&&<p className="mb-2 text-slate-600 dark:text-slate-400" data-testid="source-ocr-processing">
      {OCR_AREA_CLEANUP_LABELS[result.processing.cleanup]} · {result.processing.width} × {result.processing.height} px · {recognizerLabel}
      {result.processing.content==='table'&&<> · Cell cleanup: {result.kind==='table'&&result.nativeTableDirect?'Not required (native)':result.processing.cellCleanup
        ? OCR_AREA_CLEANUP_LABELS[result.processing.cellCleanup] : 'standard verification cleanup'}</>}
    </p>}
    <div className="grid min-w-0 gap-3 @2xl:grid-cols-2">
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
          <h4 className="font-semibold">{isEquation?'Area text fragments':result.mode==='native'?'Native PDF text':
            result.mode==='mixed'?'Native PDF text and OCR':'OCR candidates'}</h4>
          {isEquation&&<p>Automatic image-to-LaTeX is unavailable. The text below may omit equation structure.</p>}
          {result.incomplete&&<p role="status">OCR was incomplete. Native source text is shown where available.</p>}
          {!words.length&&<p role="status">No text found inside this crop.</p>}
          {!!words.length&&<p className="whitespace-pre-wrap break-words" data-testid="guided-region-ocr-text">
            {previewText}
          </p>}
          {allowTextCorrection&&!!previewText&&!isEquation&&<details className="my-2 rounded border p-2">
            <summary className="cursor-pointer font-semibold">Edit a copy of the text</summary>
            <label className="mt-2 block">Reviewed text
              <textarea className="document-review-field mt-1 block w-full rounded border p-2" rows={6}
                value={reviewedText??previewText} onChange={event=>{setReview({result,text:event.target.value});setCopyNotice('');}} />
            </label>
            <p className="mt-1">This draft is temporary. Copy it before leaving; the original reading is unchanged.</p>
          </details>}
          {canCopy&&!!(reviewedText??previewText)&&(!result.incomplete||reviewedText!==undefined)&&<button type="button" className={button} onClick={()=>void copyText()}>
            {reviewedText===undefined?'Copy preview text':'Copy reviewed text'}
          </button>}
          {copyNotice&&<p role="status">{copyNotice}</p>}
          {words.length>600&&<p>Showing the first 600 words. Mark a smaller region to review the rest.</p>}
          {isEquation&&<GuidedEquationDraft value={latex} onChange={onLatexChange} />}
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
          {!result.table&&!recoveredTable&&<p role="status">No ruled grid detected. Insert Table reuses available word-based OCR or retains the text in an editable cell.</p>}
          {!result.table&&!recoveredTable&&!!(result.fallbackWords??result.nativeWords).length&&<p>Available text: {(result.fallbackWords??result.nativeWords).map(word=>word.text).join(' ')}</p>}
          {recoveredTable&&<>
            <p role="status">{result.nativeTable
              ? result.nativeTable.verificationStatus==='draft'?'Grid reconstructed from PDF lines; '+(result.nativeTable.readingWarnings?.join(' ')||'Review the native candidate.')+' Check cells or compare with OCR.':'Grid reconstructed from PDF lines. Check the cells against the selected area.'
              : 'Printed grid reconstructed with OCR readings. Check numeric values, units and unrecognized cells.'}</p>
            <div className="overflow-auto"><table className="w-full border-collapse" aria-label="Region table candidates"><tbody>
              {recoveredTable.rows.map((row,i)=><tr key={row.id}>
                {row.cells.map(cell=><td key={cell.id} rowSpan={cell.rowSpan} colSpan={cell.colSpan} className="border align-top">
                  <button type="button" aria-label={result.nativeTableDirect?`Row ${i+1}, column ${recoveredColumnStarts.indexOf(cell.bbox.x)+1}`:`Row ${i+1}: ${cell.text||'No reading'}`} className="w-full p-1 text-left"
                    disabled={!recoveredToPdf||!pdfToPixel}
                    onClick={()=>{
                      if(recoveredToPdf&&pdfToPixel)setHighlight(projectRectWithAffineTransform(
                        projectRectWithAffineTransform(cell.bbox,recoveredToPdf),pdfToPixel));
                    }}>
                    {result.nativeTableDirect&&cell.text&&<strong>PDF: </strong>}{cell.text||'No reading'}
                    {cell.text&&cell.confidence<.8&&<span className="block text-amber-700 dark:text-amber-300">Review</span>}
                  </button>
                </td>)}
              </tr>)}
            </tbody></table></div>
          </>}
          {result.table&&<>
            {result.table.recognitionStatus!=='complete'&&<p role="status">Some OCR readings are unavailable. Check the original cells.</p>}
            {result.table.comparisonStatus==='partial'&&<p role="status">PaddleOCR readings are available for some cells.</p>}
            {result.table.comparisonStatus==='unavailable'&&<p role="status">PaddleOCR cell comparison is unavailable.</p>}
            <p>Select a cell to locate it in the crop. Compare numerical values and units with the source.</p>
            <div className="min-w-0 overflow-auto"><table className="w-full border-collapse" aria-label="Region table candidates"><tbody>
              {result.table.rows.map((row,i)=><tr key={row[0]?.id??i}>
                {row.map((cell,j)=>{
                  const native=result.nativeByCell.get(cell.id);
                  return <td key={cell.id} className="border align-top">
                    <button type="button" aria-label={`Row ${i+1}, column ${j+1}`} className="w-full p-1 text-left"
                      onClick={()=>setHighlight(cell.sourceRect)}>
                      {native&&<span className="block"><strong>PDF:</strong> {native}</span>}
                      {(!native||cell.text.trim()!==native.trim())&&<span className="block">OCR: {cell.text||'No reading'}</span>}
                      {cell.tesseractText!==undefined&&<span className="block">Tesseract original: {cell.tesseractText||'No reading'}</span>}
                      {cell.paddleText!==undefined&&<span className="block">PaddleOCR: {cell.paddleText||'No reading'}</span>}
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
