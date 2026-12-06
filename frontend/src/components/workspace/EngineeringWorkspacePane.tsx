import React, { useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ArrowLeft } from 'lucide-react';
import { useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import type { SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';
import type { VectorRegionPortOptions } from '@/core/cad-modeling/store';
import { openTakeoffWorkspace, type SourceRegionTool } from '@/core/cad-modeling/takeoffPresentation';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import type { SourceRegionMode } from './SourceRegionsPanel';
import { Cad3DWorkspace } from '../cad/LazyCad3DWorkspace';

const WorkspaceTakeoff = React.lazy(async () => ({
  default: (await import('../inspector/TakeoffInspectorTab')).TakeoffInspectorTab,
}));

const SourceRegions = React.lazy(async () => ({
  default: (await import('./SourceRegionsPanel')).SourceRegionsPanel,
}));

export function EngineeringWorkspacePane({
  is3DOpen, takeoffOpen, pageNumber, pdf, sourceRevision, sourceRegionRequest, sourceRegionMode, sampleTour=false, onShowPdf, onClose, onReturnToPdf, onLocateSourcePath, onOpenSaveProject,
}: {
  is3DOpen: boolean;
  takeoffOpen: boolean;
  pageNumber: number;
  pdf: PDFDocumentProxy | null;
  sourceRevision: string;
  sourceRegionRequest: number | null;
  sourceRegionMode: SourceRegionTool | null;
  sampleTour?: boolean;
  onShowPdf: () => void;
  onClose: () => void;
  onReturnToPdf: () => void;
  onLocateSourcePath: (preview: SourceScenePreview, pathId: string) => void;
  onOpenSaveProject: () => void;
}) {
  const [showRegions, setShowRegions] = useState(sampleTour || sourceRegionRequest!==null);
  const [regionMode,setRegionMode] = useState<SourceRegionMode>(sourceRegionMode??'canvas');
  const [regionPort,setRegionPort] = useState<{revision:string;options:VectorRegionPortOptions}>();
  // Preserve the drawn selection after a Canvas port without leaving an editable
  // overlay mounted over the ordinary PDF.
  const [regionsVisited,setRegionsVisited] = useState(sampleTour || sourceRegionRequest!==null);
  const [seenSourceRequest,setSeenSourceRequest]=useState(sourceRegionRequest);
  const [sourceEntry,setSourceEntry]=useState(0);
  if(seenSourceRequest!==sourceRegionRequest) {
    setSeenSourceRequest(sourceRegionRequest);
    if(sourceRegionRequest!==null && sourceRegionMode) {
      setShowRegions(true);
      setRegionsVisited(true);
      setRegionMode(sourceRegionMode);
      setSourceEntry(entry=>entry+1);
    }
  }
  function setOutput(options: VectorRegionPortOptions) {
    setRegionPort({revision:sourceRevision,options});
  }
  function openRegions(options?:VectorRegionPortOptions) {
    setRegionsVisited(true);
    setSourceEntry(entry=>entry+1);
    if(options) {
      setRegionMode('canvas');
      setOutput(options);
    }
    setShowRegions(true);
  }
  return (
    <section className="flex h-full min-h-0 flex-col bg-white dark:bg-slate-950" aria-label="Canvas and MTO">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b p-2 text-xs dark:border-slate-800">
        <h2 className="mr-auto font-semibold">Canvas &amp; MTO</h2>
        <button type="button" aria-pressed={!showRegions && !is3DOpen} onClick={() => { setShowRegions(false); openTakeoffWorkspace(); }}
          className="rounded border px-2 py-1 aria-pressed:bg-blue-100 dark:aria-pressed:bg-blue-950">MTO tools</button>
        <button type="button" aria-pressed={!showRegions && is3DOpen} onClick={() => { setShowRegions(false); useCanvasPresentation.getState().open(); }}
          className="rounded border px-2 py-1 aria-pressed:bg-blue-100 dark:aria-pressed:bg-blue-950">Canvas view</button>
        <button type="button" aria-pressed={showRegions} onClick={() => openRegions()}
          className="rounded border px-2 py-1 aria-pressed:bg-blue-100 dark:aria-pressed:bg-blue-950">Source Regions</button>
        <button type="button" onClick={onShowPdf}
          className="rounded border px-2 py-1 @[40rem]:hidden">Show Normal PDF</button>
        <button type="button" aria-label="Close Canvas & MTO" className="rounded border px-2 py-1" onClick={onClose}>Close</button>
      </div>
      {regionsVisited && <div hidden={!showRegions} className="min-h-0 flex-1 flex-col" style={{display:showRegions?'flex':undefined}}>
        <ErrorBoundary zone="Source Regions">
        <React.Suspense fallback={<p role="status" className="p-4 text-xs">Loading Source Regions…</p>}>
          <SourceRegions key={sourceRevision} pdf={pdf} initialPage={pageNumber} sampleTour={sampleTour}
            visible={showRegions} portOptions={regionPort?.revision===sourceRevision?regionPort.options:undefined}
            mode={regionMode} entry={sourceEntry} onModeChange={setRegionMode} onPortOptionsChange={setOutput}
            onLocateSourcePath={onLocateSourcePath}
            onOpenMto={()=>{setShowRegions(false);openTakeoffWorkspace();}}
            onPorted={() => setShowRegions(false)} />
        </React.Suspense>
        </ErrorBoundary>
      </div>}
      {is3DOpen && !showRegions ? (
        <section
          aria-label="3D Canvas"
          data-testid="workspace-3d-canvas-container"
          onKeyDown={event=>{
            if(event.key!=='Escape'||event.defaultPrevented)return;
            event.preventDefault();event.stopPropagation();
            if(!useCanvasPresentation.getState().goBack())onReturnToPdf();
          }}
          className="flex min-h-0 flex-1 flex-col overflow-hidden bg-slate-100 dark:bg-slate-950"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">3D Canvas</h2>
            <button
              type="button"
              title="Back to PDF"
              onClick={onReturnToPdf}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Return to 2D
            </button>
          </div>
          <ErrorBoundary zone="3D Canvas">
            <React.Suspense fallback={<p role="status" className="p-4 text-sm text-slate-600 dark:text-slate-300">Loading 3D Canvas…</p>}>
              <Cad3DWorkspace pageNumber={pageNumber} onLocateSourcePath={onLocateSourcePath}
                onOpenSaveProject={onOpenSaveProject} />
            </React.Suspense>
          </ErrorBoundary>
        </section>
      ) : null}
      {takeoffOpen && <div hidden={is3DOpen || showRegions} className="min-h-0 flex-1 overflow-hidden">
          <ErrorBoundary zone="Canvas & MTO">
            <React.Suspense fallback={<p role="status" className="p-4 text-xs">Loading MTO…</p>}>
              <WorkspaceTakeoff onPortRegion={openRegions} />
            </React.Suspense>
          </ErrorBoundary>
        </div>}
    </section>
  );
}
