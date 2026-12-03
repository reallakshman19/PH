import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { readGuidedSourceCadPreview } from '@/adapters/pdf-renderer/openSourceCadPreview';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';
import { engineeringDataStale, removeSourceRegion, saveSourceRegion, saveSourceRegionCalibration, useEngineeringData } from '@/core/engineering-workspace/store';
import { fitsSourcePage, isScaledPlanRegion, rectFromDrag, REGION_LINES, REGION_OCR_PROFILES, REGION_SCALES, REGION_VIEWS, type SourceRegion, type SourceRegionRect } from '@/core/engineering-workspace/sourceRegions';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { SourceCadPreview } from '@/components/cad/SourceCadPreview';
import { guidedNtsIssue } from '@/core/engineering-workspace/guidedPipePreview';
import { GuidedNtsPreview } from './GuidedNtsPreview';
import { GuidedPlanCalibration } from './GuidedPlanCalibration';
import { GuidedRegionOcr, guidedOcrLabels } from './GuidedRegionOcr';
import { applyRegionPreset, captureRegionPresetSettings } from '@/core/engineering-workspace/sourceRegionPresets';
import { SourceRegionPresetControls } from './SourceRegionPresetControls';
import { SourceRegionBatchReview } from './SourceRegionBatchReview';
import { SAMPLE_DRAWING_REGION, SAMPLE_SCAN_REGION } from '@/core/engineering-workspace/sourceRegionSampleDefinition';

const labels: Record<string, string> = { unknown: 'Not specified', nts: 'Not to scale (NTS)', scaled: 'Scaled (not calibrated)',
  'paired-outlines': 'Paired outlines', 'hidden-line': 'Hidden line', drafting: 'Drafting marks' };
const optionLabel = (value: string) => labels[value] ?? value.charAt(0).toUpperCase() + value.slice(1);
const button = 'rounded border px-2 py-1 disabled:opacity-50';
const field = 'rounded border px-2 py-1 dark:bg-slate-900';
type Frame = { page: PDFPageProxy; doc: PDFDocumentProxy; owner: DocumentMutationOwner; width: number; height: number; image: ImageData };
type Point = { x: number; y: number };
type Draft = Omit<SourceRegion, 'rect'> & {rect: SourceRegionRect | null};

function SourcePageRaster({image,pageNumber}:{image:ImageData;pageNumber:number}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  useLayoutEffect(()=>{
    // Entering a review replaces this DOM canvas. Repaint on its own mount
    // as well as when the source image changes.
    canvas.current?.getContext('2d')?.putImageData(image,0,0);
  },[image]);
  return <canvas ref={canvas} width={image.width} height={image.height} className="block h-auto w-full"
    aria-label={`Read-only PDF source page ${pageNumber}`} />;
}

export function SourceRegionsPanel({ pdf, initialPage, sampleTour=false }: { pdf: PDFDocumentProxy | null; initialPage: number; sampleTour?:boolean }) {
  const [targetPage, setTargetPage] = useState(initialPage);
  const pageNumber = Math.min(targetPage, pdf?.numPages ?? targetPage);
  const [frame, setFrame] = useState<Frame>();
  const [draft, setDraft] = useState<Draft>();
  const [drawing, setDrawing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [planRegion,setPlanRegion]=useState<SourceRegion>();
  const [ocrRegion,setOcrRegion]=useState<SourceRegion>();
  const [batchReview,setBatchReview]=useState(false);
  const [preview, setPreview] = useState<{source:SourceScenePreview; ntsRegion?:SourceRegion}>();
  const capture = useRef<{pointer: number; start: Point} | null>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const data = useEngineeringData();
  const stale = !!pdf && engineeringDataStale(captureDocumentMutationOwner().session.workingBytes);
  const current = frame?.doc === pdf && frame?.page.pageNumber === pageNumber && isDocumentMutationOwnerCurrent(frame.owner) ? frame : undefined;
  const rows = data.regions?.filter(region => region.pageNumber === pageNumber) ?? [];
  const selectedId = draft?.id;
  const savedSelection = rows.find(region=>region===draft);
  const ntsIssue = savedSelection ? guidedNtsIssue(savedSelection) : null;

  useEffect(() => {
    if (!pdf) return;
    const ctl = new AbortController();
    const owner = captureDocumentMutationOwner();
    void (async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        if (ctl.signal.aborted) return;
        const {width, height} = page.getViewport({scale:1});
        const image = await PdfRendererAdapter.rasterizePageRegion(page, {
          scale: Math.min(1.6, 1800 / Math.max(width, height)), signal: ctl.signal, includeNativeAnnotations: true,
        });
        if (!ctl.signal.aborted && isDocumentMutationOwnerCurrent(owner)) setFrame({page, doc:pdf, owner, width, height, image});
      } catch (reason) {
        if (!ctl.signal.aborted && isDocumentMutationOwnerCurrent(owner)) {
          setError(reason instanceof Error ? reason.message : 'Source page could not be rendered.');
        }
      }
    })();
    return () => { ctl.abort(); previewRequest.current?.abort(); };
  }, [pdf, pageNumber]);

  function navigate(n:number) {
    setTargetPage(n); setFrame(undefined); setDraft(undefined); setPreview(undefined);
    setDrawing(false); setError(''); setNotice(''); setPreviewing(false);
  }
  function pickSample(id:string) {
    const region=data.regions?.find(region=>region.id===id);
    if(!region)return;
    if(region.pageNumber!==pageNumber)navigate(region.pageNumber);
    setDraft(region);setDrawing(false);setError('');setNotice('');
  }
  function point(event: PointerEvent<HTMLDivElement>): Point {
    const box=event.currentTarget.getBoundingClientRect();
    const clamp=(n:number)=>Math.min(1,Math.max(0,n));
    return {x:clamp((event.clientX-box.left)/box.width)*(current?.width??0),
      y:clamp((event.clientY-box.top)/box.height)*(current?.height??0)};
  }
  function add() {
    setDraft({id:'region-'+crypto.randomUUID(), name:'', pageNumber, rect:null, view:'unknown', scale:'unknown', lines:'unknown'});
    setDrawing(true);setError('');setNotice('');
  }
  function save() {
    if (!current || !draft?.rect) return;
    setError('');
    try {
      if (!fitsSourcePage(draft.rect, current.width, current.height)) throw new Error('Region is outside this PDF page.');
      setDraft(saveSourceRegion(current.owner, {...draft, rect:draft.rect}));
      setDrawing(false);
      setNotice('Region saved in this project. Use Save Project to keep a copy.');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Region could not be saved.'); }
  }
  async function run(region:SourceRegion, guidedNts=false) {
    if (!current || !fitsSourcePage(region.rect,current.width,current.height)) {
      setError('Region is outside this source page.'); return;
    }
    previewRequest.current?.abort();
    const ctl = new AbortController();
    previewRequest.current = ctl;
    setPreviewing(true);setError('');setNotice('');
    try {
      const result=await readGuidedSourceCadPreview(current.page,current.owner,region.rect,current.image,ctl.signal);
      if (!ctl.signal.aborted && result) setPreview({source:result, ...(guidedNts ? {ntsRegion:region} : {})});
    } catch (reason) {
      if (!ctl.signal.aborted) setError(reason instanceof Error ? reason.message : 'CAD preview could not be prepared.');
    } finally {
      if (!ctl.signal.aborted) setPreviewing(false);
    }
  }
  if (batchReview && pdf) {
    return <SourceRegionBatchReview pdf={pdf} regions={data.regions??[]} onBack={()=>setBatchReview(false)}/>;
  }
  if (ocrRegion && current) {
    return <GuidedRegionOcr document={current.doc} page={current.page} region={ocrRegion} owner={current.owner}
      onBack={()=>setOcrRegion(undefined)} />;
  }
  if (planRegion && current) {
    return <GuidedPlanCalibration region={planRegion} image={current.image} pageWidth={current.width} pageHeight={current.height}
      onBack={()=>setPlanRegion(undefined)} onSave={(previous,witnesses)=>{
        const updated=saveSourceRegionCalibration(current.owner,previous,witnesses);
        setDraft(updated);setNotice('Calibration saved. Use Save Project to keep it.');
        return updated;
      }} />;
  }
  if (preview?.ntsRegion && current) {
    return <GuidedNtsPreview region={preview.ntsRegion} preview={preview.source} onBack={()=>setPreview(undefined)} />;
  }
  if (preview && current) return <section aria-label="Guided CAD preview" className="flex min-h-0 flex-1 flex-col overflow-hidden">
    <div className="flex shrink-0 items-center gap-2 border-b p-2 text-xs">
      <button className={button} type="button" onClick={()=>setPreview(undefined)}>Back to Source Regions</button>
      <strong>Read-only CAD Shapes</strong>
    </div>
    <SourceCadPreview preview={preview.source} readOnly />
  </section>;
  return <section aria-label="Source Regions" className="min-h-0 flex-1 overflow-auto p-3 text-sm">
    <h3 className="font-semibold">Source Regions</h3>
    {sampleTour && <section aria-label="Practice project guide" className="mb-2 space-y-1 rounded border border-sky-300 p-2 text-xs dark:border-sky-800">
      <h4 className="font-semibold">Source Regions practice</h4>
      <p>Open a marked region below. Preview the CAD shapes or NTS gaps on the drawing, then use Preview OCR → Read region on the scanned table.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={!current||previewing||!data.regions?.some(r=>r.id===SAMPLE_DRAWING_REGION.id)}
          onClick={()=>pickSample(SAMPLE_DRAWING_REGION.id)}>1. Select drawing region</button>
        <button type="button" className={button} disabled={!current||previewing||!data.regions?.some(r=>r.id===SAMPLE_SCAN_REGION.id)}
          onClick={()=>pickSample(SAMPLE_SCAN_REGION.id)}>2. Select scanned table</button>
      </div>
    </section>}
    <p className="mb-2 text-xs">Mark a rectangle on this read-only PDF. CAD Shapes previews only paths fully inside it. Hints select supported previews. No scale or pipe topology is inferred from the whole page.</p>
    {!pdf && <p role="status">Open a PDF to mark source regions.</p>}
    {pdf && <div className="mb-2 flex flex-wrap items-center gap-2 text-xs" aria-label="Source page navigation">
      <button className={button} type="button" disabled={pageNumber<=1 || previewing} onClick={()=>navigate(pageNumber-1)}>Previous source page</button>
      <label>Source page <input key={pageNumber} className={field+' w-20'} type="number" min={1} max={pdf.numPages}
        defaultValue={pageNumber} onKeyDown={event=>{
          const n=Number(event.currentTarget.value);
          if(event.key==='Enter' && Number.isInteger(n) && n>=1 && n<=pdf.numPages && n!==pageNumber) navigate(n);
        }} disabled={previewing} /></label>
      <span>of {pdf.numPages}</span>
      <button className={button} type="button" disabled={pageNumber>=pdf.numPages || previewing} onClick={()=>navigate(pageNumber+1)}>Next source page</button>
      <button className={button} type="button" disabled={!current || previewing || stale} onClick={add}>New rectangle</button>
      <button className={button} type="button" disabled={!data.regions?.length||previewing||stale}
        onClick={()=>{setDrawing(false);setError('');setBatchReview(true);}}>Batch OCR review</button>
    </div>}
    {stale && <p role="status">Canvas/MTO data belongs to an earlier PDF revision. Reopen the matching project to use its saved regions.</p>}
    {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {pdf && !current && !error && <p role="status">Loading source PDF page…</p>}
    {current && <>
      {rows.length > 0 && <ul className="mb-2 flex flex-wrap gap-1" aria-label="Saved source regions">
        {rows.map(region=><li key={region.id}><button type="button" className={button} aria-pressed={region.id===selectedId} disabled={previewing}
          onClick={()=>{setDraft(region);setDrawing(false);setError('');setNotice('');}}>{region.name}</button></li>)}
      </ul>}
      {draft && <div className="my-2 flex flex-wrap gap-2 rounded border p-2 text-xs">
        <label>Name <input className={field} maxLength={100} value={draft.name} disabled={previewing}
          onChange={e=>setDraft({...draft,name:e.target.value})} /></label>
        <label>View <select aria-label="View" className={field} value={draft.view} disabled={previewing}
          onChange={e=>setDraft({...draft,view:e.target.value as Draft['view']})}>
          {REGION_VIEWS.map(value=><option key={value} value={value}>{optionLabel(value)}</option>)}</select></label>
        <label>Scale <select aria-label="Scale" className={field} value={draft.scale} disabled={previewing}
          onChange={e=>setDraft({...draft,scale:e.target.value as Draft['scale']})}>
          {REGION_SCALES.map(value=><option key={value} value={value}>{optionLabel(value)}</option>)}</select></label>
        <label>Lines represent <select aria-label="Lines represent" className={field} value={draft.lines} disabled={previewing}
          onChange={e=>setDraft({...draft,lines:e.target.value as Draft['lines']})}>
          {REGION_LINES.map(value=><option key={value} value={value}>{optionLabel(value)}</option>)}</select></label>
        <label>OCR profile <select aria-label="OCR profile" className={field} value={draft.ocrProfile??'clean-text'} disabled={previewing}
          onChange={e=>setDraft({...draft,ocrProfile:e.target.value as Draft['ocrProfile']})}>
          {REGION_OCR_PROFILES.map(value=><option key={value} value={value}>{guidedOcrLabels[value]}</option>)}</select></label>
        <button className={button} type="button" disabled={previewing || !savedSelection} onClick={()=>{
          if(savedSelection){setDrawing(false);setError('');setOcrRegion(savedSelection);}
        }}>Preview OCR</button>
        <button className={button} type="button" disabled={previewing} onClick={()=>setDrawing(true)}>Draw rectangle</button>
        <button className={button} type="button" disabled={previewing || !draft.name.trim() || !draft.rect || draft.rect.width<4 || draft.rect.height<4}
          onClick={save}>Save region</button>
        <button className={button} type="button" disabled={previewing || !savedSelection}
          onClick={()=>{if(savedSelection)void run(savedSelection);}}>
          {previewing?'Preparing preview…':'Preview CAD Shapes'}
        </button>
        <button className={button} type="button" disabled={previewing || !savedSelection || Boolean(ntsIssue)}
          onClick={()=>{if(savedSelection && !ntsIssue)void run(savedSelection,true);}}>Preview NTS Pipe Runs</button>
        {savedSelection && isScaledPlanRegion(savedSelection) && <button className={button} type="button" disabled={previewing}
          onClick={()=>{
            if (!fitsSourcePage(savedSelection.rect,current.width,current.height)) {setError('Region is outside this source page.');return;}
            setDrawing(false);setError('');setPlanRegion(savedSelection);
          }}>{savedSelection.calibration?'Open calibrated plan':'Calibrate scaled plan'}</button>}
        {ntsIssue && savedSelection && !isScaledPlanRegion(savedSelection) && <span className="self-center">{ntsIssue}</span>}
        <button className={button} type="button" disabled={previewing || !rows.some(r=>r.id===draft.id)} onClick={()=>{
          try { removeSourceRegion(current.owner,draft.id);setDraft(undefined);setDrawing(false);setNotice('Region removed.'); }
          catch(reason) { setError(reason instanceof Error ? reason.message : 'Region could not be removed.'); }
        }}>Remove region</button>
        <details className="w-full">
          <summary>Region presets</summary>
          <SourceRegionPresetControls disabled={previewing} settings={captureRegionPresetSettings(draft)}
            onApply={preset=>{setDraft(value=>value?applyRegionPreset(value,preset):value);setNotice('');setError('');}} />
        </details>
      </div>}
      {drawing && <p className="mb-2 text-xs" role="status">Drag a box on the source page. Press Escape to stop drawing.</p>}
      <div className="relative mx-auto w-full max-w-4xl bg-white shadow" data-testid="source-region-page"
        style={{touchAction:drawing?'none':undefined,cursor:drawing?'crosshair':'default'}}
        tabIndex={drawing?0:undefined} onKeyDown={event=>{if(event.key==='Escape'){capture.current=null;setDrawing(false);}}}
        onPointerDown={event=>{
          if(!drawing || event.button!==0 || capture.current) return;
          event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);
          capture.current={pointer:event.pointerId,start:point(event)};
        }}
        onPointerMove={event=>{
          if(capture.current?.pointer!==event.pointerId)return;
          const rect=rectFromDrag(capture.current.start,point(event));
          setDraft(value=>value?{...value,rect}:value);
        }}
        onPointerUp={event=>{
          if(capture.current?.pointer!==event.pointerId)return;
          const rect=rectFromDrag(capture.current.start,point(event));
          capture.current=null;setDrawing(false);
          setDraft(value=>value?{...value,rect}:value);
        }}
        onPointerCancel={()=>{capture.current=null;setDrawing(false);}}>
        <SourcePageRaster image={current.image} pageNumber={pageNumber} />
        <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${current.width} ${current.height}`} preserveAspectRatio="none">
          {rows.filter(region=>region.id!==selectedId).map(region=><rect key={region.id} {...region.rect}
            fill="#0ea5e930" stroke="#0369a1" vectorEffect="non-scaling-stroke" strokeWidth={2} />)}
          {draft?.rect && <rect {...draft.rect} fill="#0ea5e950" stroke="#0369a1" vectorEffect="non-scaling-stroke" strokeWidth={2} strokeDasharray="5 3" />}
        </svg>
      </div>
    </>}
  </section>;
}
