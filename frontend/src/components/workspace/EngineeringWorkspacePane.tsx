import React, { useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';
import type { VectorRegionPortOptions } from '@/core/cad-modeling/store';
import { closeTakeoffWorkspace, type SourceRegionTool } from '@/core/cad-modeling/takeoffPresentation';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import type { SourceRegionMode } from './SourceRegionsPanel';
import { Cad3DWorkspace } from '../cad/LazyCad3DWorkspace';

const WorkspaceTakeoff = React.lazy(async () => ({
  default: (await import('../inspector/TakeoffInspectorTab')).TakeoffInspectorTab,
}));
const SourceRegions = React.lazy(async () => ({
  default: (await import('./SourceRegionsPanel')).SourceRegionsPanel,
}));
const button = 'min-h-7 rounded border px-2 text-xs aria-pressed:bg-blue-100 dark:aria-pressed:bg-blue-950 max-sm:min-h-11';

export function EngineeringTakeoffPane({onShowPdf, onClose,onAddGeometry}: {onShowPdf:()=>void; onClose:()=>void;onAddGeometry:()=>void}) {
  const closeRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => { closeRef.current?.focus({preventScroll:true}); }, []);
  return <section aria-label="MTO Takeoff" onKeyDown={event=>{
    if(event.key==='Escape'&&!event.defaultPrevented) {event.preventDefault();event.stopPropagation();onClose();}
  }} className="flex h-full min-h-0 flex-col bg-white dark:bg-slate-950">
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b p-2 text-xs dark:border-slate-800">
      <h2 className="mr-auto font-semibold">MTO Takeoff</h2>
      <button className={button+' @[40rem]:hidden'} type="button" onClick={onShowPdf}>Show Normal PDF</button>
      <button ref={closeRef} className={button} type="button" onClick={onClose}>Close MTO Takeoff</button>
    </header>
    <div className="min-h-0 flex-1 overflow-auto">
      <ErrorBoundary zone="MTO Takeoff">
        <React.Suspense fallback={<p role="status" className="p-4 text-xs">Loading takeoff…</p>}>
          <WorkspaceTakeoff mode="takeoff" onAddGeometry={onAddGeometry}/>
        </React.Suspense>
      </ErrorBoundary>
    </div>
  </section>;
}

export function EngineeringWorkspacePane({
  visible,pageNumber,pdf,sourceRevision,sourceRegionRequest,sourceRegionMode,sampleTour=false,convertedDrawing,onClose,onOpenSheetDrafting,onLocateSourcePath,onOpenSaveProject,onOpenTakeoff,onOcrSidebar,
}: {
  visible:boolean;
  pageNumber:number;
  pdf:PDFDocumentProxy|null;
  sourceRevision:string;
  sourceRegionRequest:number|null;
  sourceRegionMode:SourceRegionTool|null;
  sampleTour?:boolean;
  convertedDrawing?:React.ReactNode;
  onClose:()=>void;
  onOpenSheetDrafting:()=>void;
  onLocateSourcePath:(preview:SourceScenePreview,pathId:string)=>void;
  onOpenSaveProject:()=>void;
  onOpenTakeoff:(pageNumber?:number)=>void;
  onOcrSidebar:()=>void;
}) {
  const initialSources=sampleTour || sourceRegionRequest!==null;
  const [tab,setTab]=useState<'canvas'|'sources'|'tools'|'converted'>(convertedDrawing?'converted':initialSources?'sources':'canvas');
  const [regionMode,setRegionMode]=useState<SourceRegionMode>(sourceRegionMode==='takeoff-geometry'?'canvas':sourceRegionMode??'canvas');
  const [regionPort,setRegionPort]=useState<{revision:string;options:VectorRegionPortOptions}>();
  const [regionsVisited,setRegionsVisited]=useState(initialSources);
  const [toolsVisited,setToolsVisited]=useState(false);
  const [seenSourceRequest,setSeenSourceRequest]=useState(sourceRegionRequest);
  const [sourceEntry,setSourceEntry]=useState(0);
  const [branchesOpen,setBranchesOpen]=useState(false);
  const backRef=React.useRef<HTMLButtonElement>(null);
  const setView=useCanvasPresentation(state=>state.setView);
  const view=useCanvasPresentation(state=>state.view);
  const selection=useCanvasPresentation(state=>state.sourceIds);
  const [priorSelection,setPriorSelection]=useState(selection);
  const hasConverted=Boolean(convertedDrawing);
  const [priorConverted,setPriorConverted]=useState(hasConverted);
  React.useEffect(()=>{if(visible)backRef.current?.focus({preventScroll:true});},[visible]);
  if(priorConverted!==hasConverted) {
    setPriorConverted(hasConverted);
    if(hasConverted||tab==='converted')setTab(hasConverted?'converted':'canvas');
  }
  if(priorSelection!==selection) {
    setPriorSelection(selection);
    if(selection&&visible)setTab('canvas');
  }
  if(seenSourceRequest!==sourceRegionRequest) {
    setSeenSourceRequest(sourceRegionRequest);
    if(sourceRegionRequest!==null && sourceRegionMode) {
      setTab('sources');setRegionsVisited(true);setRegionMode(sourceRegionMode==='takeoff-geometry'?'canvas':sourceRegionMode);
      setSourceEntry(entry=>entry+1);
    }
  }

  function openRegions(options?:VectorRegionPortOptions) {
    setRegionsVisited(true);setSourceEntry(entry=>entry+1);
    if(options){setRegionMode('canvas');setRegionPort({revision:sourceRevision,options});}
    setTab('sources');
  }
  function showCanvas(next:'shapes'|'piping') {
    useCanvasPresentation.getState().open();
    closeTakeoffWorkspace();
    setView(next);
    setTab('canvas');
  }
  return <section aria-label="Canvas V3 workspace"
    className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white dark:bg-slate-950"
    onKeyDown={event=>{
      if(event.key!=='Escape'||event.defaultPrevented||event.target instanceof HTMLSelectElement)return;
      event.preventDefault();event.stopPropagation();
      if(tab==='sources'&&sourceRegionMode==='takeoff-geometry'){onOpenTakeoff();return;}
      if(tab!=='canvas'&&tab!=='converted')setTab(convertedDrawing?'converted':'canvas');
      else if(tab==='converted'||!useCanvasPresentation.getState().goBack())onClose();
    }}>
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b p-2 text-xs dark:border-slate-800">
      {sourceRegionMode==='takeoff-geometry'
        ? <button ref={backRef} type="button" className={button} onClick={()=>onOpenTakeoff()}>Back to MTO Takeoff</button>
        : <button ref={backRef} type="button" title="Back to PDF" className={button} onClick={onClose}>Back to PDF</button>}
      <h2 className="mr-auto font-semibold">Canvas V3</h2>
      {convertedDrawing && <button type="button" className={button} aria-pressed={tab==='converted'} onClick={()=>setTab('converted')}>Converted drawing</button>}
      <button type="button" className={button} title="2D view of existing PDF drawing geometry" aria-pressed={tab==='canvas'&&view==='shapes'} onClick={()=>showCanvas('shapes')}>2D</button>
      <button type="button" className={button} aria-pressed={tab==='canvas'&&view!=='shapes'} onClick={()=>showCanvas('piping')}>3D</button>
      {tab==='canvas' && pdf && !convertedDrawing && !sourceRegionMode && <button type="button" className={button} onClick={onOpenSheetDrafting}>CAD &amp; Scale</button>}
      <button type="button" className={button} aria-pressed={tab==='sources'} onClick={()=>openRegions()}>PDF sources</button>
      <button type="button" className={button} aria-pressed={tab==='tools'} onClick={()=>{setToolsVisited(true);setTab('tools');}}>PDF tools</button>
    </header>
    {regionsVisited&&<div hidden={tab!=='sources'} className="min-h-0 flex-1 flex-col" style={{display:tab==='sources'?'flex':undefined}}>
      <ErrorBoundary zone="PDF source manager">
        <React.Suspense fallback={<p role="status" className="p-4 text-xs">Loading PDF sources…</p>}>
          <SourceRegions key={sourceRevision} pdf={pdf} initialPage={pageNumber} sampleTour={sampleTour} visible={visible&&tab==='sources'}
            takeoffGeometry={sourceRegionMode==="takeoff-geometry"} portOptions={regionPort?.revision===sourceRevision?regionPort.options:undefined}
            mode={regionMode} entry={sourceEntry} onModeChange={setRegionMode}
            onPortOptionsChange={options=>setRegionPort({revision:sourceRevision,options})}
            onLocateSourcePath={onLocateSourcePath}
            onOpenMto={()=>onOpenTakeoff()} onOcrSidebar={onOcrSidebar}
            onPorted={page=>{if(sourceRegionMode==='takeoff-geometry'){onOpenTakeoff(page);return;}closeTakeoffWorkspace();useCanvasPresentation.getState().open();setTab('canvas');}}/>
        </React.Suspense>
      </ErrorBoundary>
    </div>}
    {convertedDrawing&&<div hidden={tab!=='converted'} inert={tab!=='converted'}
      className="min-h-0 flex-1 flex-col" style={{display:tab==='converted'?'flex':undefined}}>{convertedDrawing}</div>}
    {toolsVisited&&<div hidden={tab!=='tools'} inert={tab!=='tools'} className="min-h-0 flex-1 overflow-auto">
      <ErrorBoundary zone="PDF tools"><React.Suspense fallback={<p role="status">Loading PDF tools…</p>}>
        <WorkspaceTakeoff mode="port" onPortRegion={openRegions} onCanvasOpened={()=>setTab('canvas')}/>
      </React.Suspense></ErrorBoundary>
    </div>}
    {visible&&tab==='canvas'&&<>
      <div aria-label="3D Canvas" role="region" data-testid="workspace-3d-canvas-container" className="flex min-h-0 flex-1 flex-col overflow-auto bg-slate-100 dark:bg-slate-950">
        <ErrorBoundary zone="Canvas"><React.Suspense fallback={<p role="status" className="p-4 text-xs">Loading Canvas…</p>}>
          <Cad3DWorkspace pageNumber={pageNumber} onLocateSourcePath={onLocateSourcePath} onOpenSaveProject={onOpenSaveProject} onChoosePdfRegion={openRegions}/>
        </React.Suspense></ErrorBoundary>
      </div>
      <details open={branchesOpen} className="max-h-[45%] shrink-0 overflow-auto border-t p-2 text-xs" onToggle={event=>setBranchesOpen(event.currentTarget.open)}>
        <summary className="min-h-7 cursor-pointer font-semibold">Branches &amp; exports</summary>
        {branchesOpen&&<ErrorBoundary zone="Canvas branches"><React.Suspense fallback={<p role="status">Loading branches…</p>}>
          <WorkspaceTakeoff mode="branches"/>
        </React.Suspense></ErrorBoundary>}
      </details>
    </>}
  </section>;
}
