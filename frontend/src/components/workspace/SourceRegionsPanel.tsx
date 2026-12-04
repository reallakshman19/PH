import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { portGuidedSourceCadPreview, readGuidedSourceCadPreview } from '@/adapters/pdf-renderer/openSourceCadPreview';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';
import { engineeringDataStale, removeSourceRegion, saveSourceRegion, saveSourceRegionCalibration } from '@/core/engineering-workspace/store';
import { fitsSourcePage, isScaledPlanRegion, rectFromDrag, REGION_LINES, REGION_OCR_PROFILES, REGION_SCALES, REGION_VIEWS, type SourceRegion, type SourceRegionRect } from '@/core/engineering-workspace/sourceRegions';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { SourceCadPreview } from '@/components/cad/SourceCadPreview';
import { guidedNtsIssue } from '@/core/engineering-workspace/guidedPipePreview';
import { GuidedNtsPreview } from './GuidedNtsPreview';
import { GuidedPlanCalibration } from './GuidedPlanCalibration';
import { RegionMtoReview } from './RegionMtoReview';
import { GuidedRegionOcr, guidedOcrLabels } from './GuidedRegionOcr';
import { applyRegionPreset, captureRegionPresetSettings } from '@/core/engineering-workspace/sourceRegionPresets';
import { SourceRegionPresetControls } from './SourceRegionPresetControls';
import { SourceRegionBatchReview } from './SourceRegionBatchReview';
import { useCadModelingStore, type VectorRegionPortOptions } from '@/core/cad-modeling/store';
import { useEngineeringInputs } from '@/core/engineering-workspace/inputs';
import { openCompletedSourceRegionOcr } from '@/core/ocr/sourceRegionOcrRequest';
import { OCR_AREA_CLEANUP_CHOICES } from '@/core/ocr/ocrAreaProcessing';
import { isOcrRegionImageCleanup } from '@/core/ocr/ocrRegionModel';
import { SAMPLE_DRAWING_REGION, SAMPLE_SCAN_REGION } from '@/core/engineering-workspace/sourceRegionSampleDefinition';

const EngineeringV3Workspace=lazy(()=>import('../engineering-v3/EngineeringV3Workspace'));

const labels: Record<string, string> = { unknown: 'Not specified', nts: 'Not to scale (NTS)', scaled: 'Scaled (not calibrated)',
  'paired-outlines': 'Paired outlines', 'hidden-line': 'Hidden line', drafting: 'Drafting marks' };
const optionLabel = (value: string) => labels[value] ?? value.charAt(0).toUpperCase() + value.slice(1);
const button = 'rounded border px-2 py-1 disabled:opacity-50';
const field = 'rounded border px-2 py-1 dark:bg-slate-900';
type Frame = { page: PDFPageProxy; doc: PDFDocumentProxy; owner: DocumentMutationOwner; width: number; height: number; image: ImageData };
type Point = { x: number; y: number };
export type SourceRegionMode = 'canvas' | 'mto' | 'ocr';
const modes: readonly { id: SourceRegionMode; label: string }[] = [
  {id:'canvas',label:'Canvas'}, {id:'mto',label:'MTO'}, {id:'ocr',label:'OCR'},
];
const sourceOcrHelp = {
  'clean-text':'For readable prose or labels. Uses selectable PDF text where available.',
  'low-contrast':'For faded or unevenly lit text. Enhances the crop before OCR.',
  'ruled-table':'For tables with visible grid lines. Review the readings cell by cell.',
  equation:'Preserves symbols for visual review and an editable LaTeX draft.',
};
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

export function SourceRegionsPanel({ pdf, initialPage, sampleTour=false, visible=true, portOptions, mode, entry, onModeChange, onPortOptionsChange, onOpenMto, onPorted }: {
  pdf: PDFDocumentProxy | null; initialPage: number; sampleTour?:boolean; visible?:boolean;
  portOptions?:VectorRegionPortOptions; mode:SourceRegionMode; entry:number; onModeChange:(mode:SourceRegionMode)=>void;
  onPortOptionsChange:(options:VectorRegionPortOptions)=>void; onOpenMto:()=>void; onPorted:()=>void;
}) {
  const tabsId=useId();
  const [zoom,setZoom]=useState(1);
  const [targetPage, setTargetPage] = useState(initialPage);
  const pageNumber = Math.min(targetPage, pdf?.numPages ?? targetPage);
  const [frame, setFrame] = useState<Frame>();
  const [draft, setDraft] = useState<Draft>();
  const [drawing, setDrawing] = useState(false);
  const [dragRect,setDragRect]=useState<SourceRegionRect>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [planRegion,setPlanRegion]=useState<SourceRegion>();
  const [mtoRegion,setMtoRegion]=useState<SourceRegion>();
  const [ocrReview,setOcrReview]=useState<{region:SourceRegion;frame:Frame}>();
  const [batchReview,setBatchReview]=useState(false);
  const [v3Region,setV3Region]=useState<{region:SourceRegion;frame:Frame}>();
  const [preview, setPreview] = useState<{source:SourceScenePreview; ntsRegion?:SourceRegion}>();
  const capture = useRef<{pointer: number; start: Point} | null>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const [seenEntry,setSeenEntry]=useState(entry);
  const [seenOcrSource,setSeenOcrSource]=useState({pdf,visible});
  if(seenOcrSource.pdf!==pdf || seenOcrSource.visible!==visible) {
    setSeenOcrSource({pdf,visible});
    setOcrReview(undefined);
    setV3Region(undefined);
  }
  if(seenEntry!==entry) {
    // A new entry returns to the selector, not a previous mode's review.
    // Keep the page and draft, which belong to the shared source workspace.
    setSeenEntry(entry);
    setPreview(undefined);
    setPlanRegion(undefined);
    setOcrReview(undefined);
    setMtoRegion(undefined);
    setBatchReview(false);
    setV3Region(undefined);
  }
  const {annotations,pageCalibrations,data}=useEngineeringInputs();
  const stale = !!pdf && engineeringDataStale(captureDocumentMutationOwner().session.workingBytes);
  const current = frame?.doc === pdf && frame?.page.pageNumber === pageNumber && isDocumentMutationOwnerCurrent(frame.owner) ? frame : undefined;
  const rows = data.regions?.filter(region => region.pageNumber === pageNumber) ?? [];
  const selectedId = draft?.id;
  const savedSelection = rows.find(region=>region===draft);
  const selected = !stale && current && draft?.pageNumber===pageNumber && draft.rect
    && draft.rect.width>=4 && draft.rect.height>=4 && fitsSourcePage(draft.rect,current.width,current.height)
    ? {...draft,name:draft.name.trim()||`Page ${pageNumber} selection`,rect:draft.rect}
    : undefined;
  const ntsIssue = selected ? guidedNtsIssue(selected) : null;
  const explicitConversion=portOptions?.mode==='pipe' || portOptions?.editableCanvasObjects===true;
  // Guided NTS is sheet evidence, not generated pipe lengths or a guessed 3D model.
  const pipeV3=portOptions?.mode==='pipe';
  const canRun=Boolean(selected) && !previewing && !drawing;
  const putRegionInMode=(next:SourceRegionMode)=>{
    onModeChange(next);
    setError('');
    setNotice('');
  };

  useLayoutEffect(()=>()=>previewRequest.current?.abort(),[entry]);

  useEffect(()=>{
    if(!visible) previewRequest.current?.abort();
  },[visible]);

  function stopDrawing() {
    capture.current=null;
    setDragRect(undefined);
    setDrawing(false);
  }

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
    stopDrawing(); setError(''); setNotice(''); setPreviewing(false);
  }
  function pickSample(id:string, nextMode:SourceRegionMode) {
    const region=data.regions?.find(region=>region.id===id);
    if(!region)return;
    if(region.pageNumber!==pageNumber)navigate(region.pageNumber);
    setDraft(region);setDrawing(false);putRegionInMode(nextMode);
  }
  function point(event: PointerEvent<HTMLDivElement>): Point {
    const box=event.currentTarget.getBoundingClientRect();
    const clamp=(n:number)=>Math.min(1,Math.max(0,n));
    return {x:clamp((event.clientX-box.left)/box.width)*(current?.width??0),
      y:clamp((event.clientY-box.top)/box.height)*(current?.height??0)};
  }
  function add() {
    setDraft({id:'region-'+crypto.randomUUID(), name:'', pageNumber, rect:null, view:'unknown', scale:'unknown', lines:'unknown'});
    capture.current=null;setDragRect(undefined);setDrawing(true);setError('');setNotice('');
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
  async function run(region:SourceRegion, action:'preview'|'nts'|'port') {
    if (!current || stale || !fitsSourcePage(region.rect,current.width,current.height)) {
      setError('Region is outside this source page.'); return;
    }
    previewRequest.current?.abort();
    const ctl = new AbortController();
    previewRequest.current = ctl;
    stopDrawing();setPreviewing(true);setError('');setNotice('');
    try {
      const currentRevision=()=>!ctl.signal.aborted && isDocumentMutationOwnerCurrent(current.owner);
      if(action==='port' && portOptions && explicitConversion) {
        const [{portPdfPageVectorsToAnnotations},{commitVectorPort},{resolvePageDisplayCalibration}]=await Promise.all([
          import('@/adapters/pdf-renderer/pdfVectorToCanvasService'),
          import('@/core/cad-modeling/commitVectorPort'),
          import('@/core/annotations/calibration'),
        ]);
        if(!currentRevision()) return;
        const result=await portPdfPageVectorsToAnnotations(current.page,{
          mode:portOptions.mode,
          pageId:current.owner.session.pageGraph?.pages[region.pageNumber-1]?.pageId,
          calibration:resolvePageDisplayCalibration(pageCalibrations[region.pageNumber],annotations,region.pageNumber),
          extract:{
            regionRect:region.rect,
            includeLayers:portOptions.selectedLayer?[portOptions.selectedLayer]:undefined,
            includeTextAnchors:portOptions.includeTextLabels||portOptions.attachBranchLabels,
          },
          import:{importTextLabels:portOptions.includeTextLabels},
          attachBranchLabels:portOptions.attachBranchLabels,
        });
        if(!currentRevision()) return;
        const cad=useCadModelingStore.getState();
        if(result.layersDetected.length)cad.setVectorLayersDetected(result.layersDetected);
        const committed=commitVectorPort(current.owner,result.annotations,portOptions.mode,region.pageNumber);
        if(committed==='committed') {
          cad.setVectorRoiStatus(`Ported region: ${result.stats.polylinesCreated} polylines, ${result.stats.linesCreated} lines, ${result.stats.rectsCreated} rects, ${result.stats.polygonsCreated} polygons, ${result.attachedBranchCount} tags`);
          onPorted();
        } else if(committed==='no-geometry') {
          setNotice('No editable vectors found in this rectangle. For scans, select Recognize area under OCR.');
        }
        return;
      }
      const result=await readGuidedSourceCadPreview(current.page,current.owner,region.rect,current.image,ctl.signal);
      if (!currentRevision() || !result) return;
      if(action==='port') {
        const layer=portOptions?.selectedLayer;
        if(!result.scene.paths.some(path=>!layer||path.layerName===layer)) {
          setNotice(layer?'No paths from the selected layer are fully inside this rectangle.'
            :'No vector paths are fully inside this rectangle. Enlarge it or select Recognize area under OCR for scans.');
          return;
        }
        const reference=await PdfRendererAdapter.rasterizePageRegion(current.page,{
          scale:Math.min(1.5,2400/Math.max(current.width,current.height)),signal:ctl.signal,
        });
        if(await portGuidedSourceCadPreview({...result,reference,layer,sourceRegion:region,fullPageReference:true},ctl.signal)) {
          useCadModelingStore.getState().setVectorRoiStatus('CAD region loaded in Canvas. No annotations were added.');
          onPorted();
        }
      } else setPreview({source:{...result,sourceRegion:region}, ...(action==='nts' ? {ntsRegion:region} : {})});
    } catch (reason) {
      if (!ctl.signal.aborted) setError(reason instanceof Error ? reason.message : 'CAD preview could not be prepared.');
    } finally {
      if (previewRequest.current===ctl) {
        previewRequest.current=null;
        setPreviewing(false);
      }
    }
  }
  function openV3Page(){
    if(!current)return;
    stopDrawing();
    const rect={x:0,y:0,width:current.width,height:current.height};
    const region:SourceRegion={id:'v3-page-'+pageNumber,pageNumber,name:'Whole page '+pageNumber,rect,view:draft?.view??'unknown',scale:draft?.scale??'unknown',lines:draft?.lines??'unknown'};
    setV3Region({region,frame:current});
  }
  if(v3Region && current===v3Region.frame && visible) return <Suspense fallback={<p role="status">Loading Engineering V3…</p>}><EngineeringV3Workspace key={JSON.stringify([current.owner.session.activeRevisionId,v3Region.region.id,v3Region.region.rect])} document={current.doc} page={current.page} owner={current.owner} region={v3Region.region} reference={current.image} onBack={()=>setV3Region(undefined)}/></Suspense>;
  if (batchReview && pdf) {
    return <SourceRegionBatchReview pdf={pdf} regions={data.regions??[]} onBack={()=>setBatchReview(false)}/>;
  }
  if (mtoRegion && current && visible) {
    return <RegionMtoReview document={current.doc} page={current.page} owner={current.owner} region={mtoRegion}
      onBack={()=>setMtoRegion(undefined)} onLoaded={()=>{setMtoRegion(undefined);onPorted();}} />;
  }
  if (ocrReview && current === ocrReview.frame && visible && !stale && mode==='ocr') {
    return <GuidedRegionOcr document={current.doc} page={current.page} region={ocrReview.region} owner={current.owner}
      onBack={()=>setOcrReview(undefined)}
      onOpenInOcrPane={(initialResult,initialLatex,initialSettings)=>{
        openCompletedSourceRegionOcr({
          document:current.doc,page:current.page,owner:current.owner,region:ocrReview.region,initialResult,initialLatex,initialSettings,
        });
        setOcrReview(undefined);
      }} />;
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
      <p>Open a marked region below. Preview the CAD shapes or NTS gaps on the drawing, then select Recognize area on the scanned table.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={!current||previewing||!data.regions?.some(r=>r.id===SAMPLE_DRAWING_REGION.id)}
          onClick={()=>pickSample(SAMPLE_DRAWING_REGION.id,'canvas')}>1. Select drawing region</button>
        <button type="button" className={button} disabled={!current||previewing||!data.regions?.some(r=>r.id===SAMPLE_SCAN_REGION.id)}
          onClick={()=>pickSample(SAMPLE_SCAN_REGION.id,'ocr')}>2. Select scanned table</button>
      </div>
    </section>}
    <p className="mb-2 text-xs">Draw once on this read-only source PDF. Canvas, MTO and OCR share the same rectangle. Normal PDF stays independent.</p>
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
      <button className={button} type="button" disabled={!current||drawing||zoom===1} onClick={()=>setZoom(1)}>Fit source page</button>
      <button className={button} type="button" aria-label="Zoom out source PDF" disabled={!current||drawing||zoom===1}
        onClick={()=>setZoom(value=>Math.max(1,value-.25))}>−</button>
      <button className={button} type="button" aria-label="Zoom in source PDF" disabled={!current||drawing||zoom===3}
        onClick={()=>setZoom(value=>Math.min(3,value+.25))}>+</button>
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
        <button className={button} type="button" disabled={previewing || drawing || stale}
          onClick={()=>setDrawing(true)}>{draft.rect?'Redraw rectangle':'Draw rectangle'}</button>
        <button className={button} type="button" disabled={!canRun || !draft.name.trim()}
          onClick={save}>Save region</button>
        <button className={button} type="button" disabled={previewing || stale} onClick={()=>{
          try {
            const persisted=rows.some(r=>r.id===draft.id);
            if(persisted) removeSourceRegion(current.owner,draft.id);
            setDraft(undefined);stopDrawing();setError('');setNotice(persisted?'Region removed.':'Rectangle discarded.');
          }
          catch(reason) { setError(reason instanceof Error ? reason.message : 'Region could not be removed.'); }
        }}>Remove region</button>
        <details className="w-full">
          <summary>Region presets</summary>
          <SourceRegionPresetControls disabled={previewing} settings={captureRegionPresetSettings(draft)}
            onApply={preset=>{setDraft(value=>value?applyRegionPreset(value,preset):value);setNotice('');setError('');}} />
        </details>
      </div>}
      <div role="tablist" aria-label="Source region mode" className="mt-2 grid grid-cols-3 gap-1 rounded border p-1 text-xs">
        {modes.map(({id,label},index)=><button key={id} id={tabsId+'-'+id} type="button" role="tab"
          aria-selected={mode===id} aria-controls={tabsId+'-panel-'+id} tabIndex={mode===id?0:-1}
          disabled={previewing}
          className={button+' aria-selected:border-sky-500 aria-selected:bg-sky-100 dark:aria-selected:bg-sky-900'}
          onClick={()=>putRegionInMode(id)}
          onKeyDown={event=>{
            const delta=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;
            const next=event.key==='Home'?0:event.key==='End'?modes.length-1:delta?(index+delta+modes.length)%modes.length:null;
            if(next===null)return;
            event.preventDefault();event.stopPropagation();
            const nextId=modes[next].id;
            putRegionInMode(nextId);
            document.getElementById(tabsId+'-'+nextId)?.focus();
          }}>{label}</button>)}
      </div>
      {modes.map(({id})=><div key={id} id={tabsId+'-panel-'+id} role="tabpanel" aria-labelledby={tabsId+'-'+id}
        hidden={mode!==id} className={mode===id?'mb-2 flex flex-wrap items-center gap-2 rounded border p-2 text-xs':''}>
        {mode===id && id==='canvas' && <>
          <label>Canvas output <select className={field} disabled={previewing}
            value={portOptions?.mode==='pipe'?'pipe':portOptions?.editableCanvasObjects?'editable':'linked'}
            onChange={event=>{
              const output=event.target.value;
              onPortOptionsChange({includeTextLabels:false,attachBranchLabels:false,...portOptions,
                mode:output==='pipe'?'pipe':'cad',editableCanvasObjects:output==='editable'});
            }}>
            <option value="linked">Source-linked CAD Shapes</option>
            <option value="editable">Editable CAD Shapes</option>
            <option value="pipe">Pipe Runs · Engineering V3</option>
          </select></label>
          {portOptions?.selectedLayer && <button className={button} type="button" disabled={previewing}
            onClick={()=>onPortOptionsChange({...portOptions,selectedLayer:undefined})}>
            Clear layer filter ({portOptions.selectedLayer})
          </button>}
          {!selected && <p className="w-full">Select a saved region or draw a rectangle on the source PDF.</p>}
          {draft && <>
            <label>View <select aria-label="View" className={field} value={draft.view} disabled={previewing}
              onChange={e=>setDraft({...draft,view:e.target.value as Draft['view']})}>
              {REGION_VIEWS.map(value=><option key={value} value={value}>{optionLabel(value)}</option>)}</select></label>
            <label>Scale <select aria-label="Scale" className={field} value={draft.scale} disabled={previewing}
              onChange={e=>setDraft({...draft,scale:e.target.value as Draft['scale']})}>
              {REGION_SCALES.map(value=><option key={value} value={value}>
                {value==='scaled'&&draft.calibration?'Scaled (calibrated)':optionLabel(value)}
              </option>)}</select></label>
            <label>Lines represent <select aria-label="Lines represent" className={field} value={draft.lines} disabled={previewing}
              onChange={e=>setDraft({...draft,lines:e.target.value as Draft['lines']})}>
              {REGION_LINES.map(value=><option key={value} value={value}>{optionLabel(value)}</option>)}</select></label>
            <button className={button} type="button" disabled={previewing || drawing || !selected}
              onClick={()=>{if(selected)void run(selected,'preview');}}>
              Preview CAD Shapes
            </button>
            <button className={button} type="button" disabled={previewing || drawing || !selected}
              onClick={()=>{if(selected&&current&&pipeV3){stopDrawing();setV3Region({region:selected,frame:current});}else if(selected)void run(selected,'port');}}>Port selection/region</button>
            {pipeV3&&selected&&selected.scale!=='nts'&&<button className={button} type="button" disabled={previewing||drawing} onClick={()=>void run(selected,'port')}>Existing Pipe Runs</button>}
            <button className={button} type="button" disabled={previewing || drawing || !selected || Boolean(ntsIssue)}
              onClick={()=>{if(selected && !ntsIssue)void run(selected,'nts');}}>Preview NTS Pipe Runs</button>
            {savedSelection && isScaledPlanRegion(savedSelection) && <button className={button} type="button" disabled={previewing || drawing || stale}
              onClick={()=>{
                if (!fitsSourcePage(savedSelection.rect,current.width,current.height)) {setError('Region is outside this source page.');return;}
                stopDrawing();setError('');setPlanRegion(savedSelection);
              }}>{savedSelection.calibration?'Open calibrated plan':'Calibrate scaled plan'}</button>}
            {ntsIssue && selected && !isScaledPlanRegion(selected) && <span className="self-center">{ntsIssue}</span>}
          </>}
        </>}
        {mode===id && id==='mto' && <>
          <p className="w-full">{selected?'The same rectangle is selected.':'Select a saved region or draw a rectangle on the source PDF.'}
            {' '}Mark one complete ruled material table. Only checked rows with a verified Canvas link can be loaded.</p>
          <button type="button" className={button} disabled={!canRun} onClick={()=>{if(selected)setMtoRegion(selected);}}>
            Preview material table
          </button>
          <button type="button" className={button} onClick={onOpenMto}>Open existing MTO tools</button>
        </>}
        {mode===id && id==='ocr' && <>
          <p className="w-full">{selected
            ? 'Read the marked source area, then review the same crop in the OCR pane.'
            : 'Draw a rectangle or choose a saved source region.'}</p>
          {draft && <div className="w-full space-y-2">
            <label className="block">Read as
              <select className={`${field} mt-1 block max-w-full`} aria-describedby={`${tabsId}-ocr-help`}
                value={draft.ocrProfile??'clean-text'} disabled={previewing}
                onChange={e=>setDraft({...draft,ocrProfile:e.target.value as Draft['ocrProfile']})}>
                {REGION_OCR_PROFILES.map(value=><option key={value} value={value}>{guidedOcrLabels[value]}</option>)}
              </select>
            </label>
            <p id={`${tabsId}-ocr-help`}>{sourceOcrHelp[draft.ocrProfile??'clean-text']}</p>
            <label className="block">
              {draft.ocrProfile==='ruled-table'?'Cell image cleanup':'Image cleanup for this area'}
              <select className={`${field} mt-1 block max-w-full`} value={draft.imageCleanup ?? ''} disabled={previewing}
                onChange={event => {
                  const value = event.currentTarget.value;
                  setDraft({...draft, imageCleanup:isOcrRegionImageCleanup(value) ? value : undefined});
                }}>
                <option value="">Automatic</option>
                {Object.entries(OCR_AREA_CLEANUP_CHOICES).map(([value,label])=>(
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            {draft.ocrProfile==='ruled-table'&&<p>The grid uses original pixels. Cleanup applies to cell readings.</p>}
            <button className={`${button} font-semibold`} type="button" disabled={!canRun} onClick={()=>{
              if(selected && current) {
                setError('');setNotice('');
                setOcrReview({region:selected,frame:current});
              }
            }}>Recognize area</button>
          </div>}
          <div className="w-full space-y-1 border-t pt-2">
            <button className={button} type="button" disabled={!data.regions?.length||previewing||stale||drawing}
              onClick={()=>{stopDrawing();setError('');setBatchReview(true);}}>Batch OCR review</button>
            <p>Save each source region with its own Read as choice to review several together.</p>
          </div>
        </>}
      </div>)}
      <div className="my-2 flex items-center gap-2 border rounded p-2 text-xs">
        <button type="button" className={button+' font-semibold'} disabled={!canRun} onClick={()=>{if(selected&&current){stopDrawing();setV3Region({region:selected,frame:current});}}}>Engineering V3</button>
        <button className={button} type="button" disabled={!current||previewing||drawing} onClick={openV3Page}>Engineering V3 · whole page</button>
        <span>Reconstruct a selected region or the entire source page.</span>
      </div>
      {drawing && <div className="mb-2 flex items-center gap-2 text-xs">
        <p role="status">Drag a box on the source page. Press Escape to stop drawing.</p>
        <button className={button} type="button" onClick={stopDrawing}>Cancel rectangle</button>
      </div>}
      <div className="overflow-auto" aria-label="Source PDF viewport">
        <div className="relative mx-auto bg-white shadow" data-testid="source-region-page"
          style={{width:`min(${100*zoom}%, ${56*zoom}rem, ${60*zoom*current.width/current.height}dvh)`,
            touchAction:drawing?'none':undefined,cursor:drawing?'crosshair':'default'}}
          tabIndex={drawing?0:undefined} onKeyDown={event=>{if(event.key==='Escape'&&drawing){event.stopPropagation();stopDrawing();}}}
          onPointerDown={event=>{
            if(!drawing || event.button!==0 || capture.current) return;
            event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);
            capture.current={pointer:event.pointerId,start:point(event)};
          }}
          onPointerMove={event=>{
            if(capture.current?.pointer!==event.pointerId)return;
            const rect=rectFromDrag(capture.current.start,point(event));
            setDragRect(rect);
          }}
          onPointerUp={event=>{
            if(capture.current?.pointer!==event.pointerId)return;
            const rect=rectFromDrag(capture.current.start,point(event));
            stopDrawing();
            if(rect.width<4||rect.height<4) {setError('Draw a larger rectangle (at least 4 × 4 PDF points).');return;}
            setError('');
            setDraft(value=>value?{...value,rect,calibration:undefined}:value);
          }}
          onPointerCancel={stopDrawing} onLostPointerCapture={()=>{if(capture.current)stopDrawing();}}>
          <SourcePageRaster image={current.image} pageNumber={pageNumber} />
          <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${current.width} ${current.height}`} preserveAspectRatio="none">
            {rows.filter(region=>region.id!==selectedId).map(region=><rect key={region.id} {...region.rect}
              fill="#0ea5e930" stroke="#0369a1" vectorEffect="non-scaling-stroke" strokeWidth={2} />)}
            {(dragRect || draft?.rect) && <rect {...(dragRect ?? draft?.rect)} fill="#0ea5e950" stroke="#0369a1" vectorEffect="non-scaling-stroke" strokeWidth={2} strokeDasharray="5 3" />}
          </svg>
        </div>
      </div>
    </>}
  </section>;
}
