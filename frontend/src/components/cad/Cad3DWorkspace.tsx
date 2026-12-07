import { lazy,Suspense,useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useEngineeringInputs } from '@/core/engineering-workspace/inputs';
import { harvestLoopsFromAnnotations } from '@/core/cad-modeling/annotationLoops';
import { CANVAS_VIEW_LABELS, getCanvasGeometryKind, useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import { useCadModelingStore } from '@/core/cad-modeling/store';
import { usePipingTableStore } from '@/core/pipeline-geometry/table-store/pipingTableStore';
import { usePipingModelSync } from '@/core/pipeline-geometry/table-store/usePipingModelSync';
import type { FullXmlBuilderModel } from '@/core/pipeline-geometry/types';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { isDocumentMutationOwnerCurrent } from '@/core/session/mutationOwner';
import { clearSourceScene, useSourceSceneStore, type SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';
import {usePdfStore} from '@/core/session/pdfStore';
import { useReviewStore } from '@/core/review/store';
import { Cad3DInspectorSection } from '../inspector/Cad3DInspectorSection';
import { Piping3DViewer } from '../inspector/Piping3DViewer';
import { CanvasProjectBackup } from './CanvasProjectBackup';
import { CadShapePreview } from './CadShapePreview';
import { NtsJoinPanel } from './NtsJoinPanel';
import { MeasuredJoinPanel } from './MeasuredJoinPanel';
import { EMPTY_JOIN_GEOMETRY, useNtsJoinStore, visibleNtsJoins } from '@/core/pipe-join/ntsJoinStore';
import type { JoinCandidate } from '@/core/pipe-join/ntsJoin';
import { Cad3DViewportDock } from './Cad3DViewportDock';

const WholePdfCanvasV3=lazy(()=>import('../engineering-v3/WholePdfCanvasV3'));

export default function Cad3DWorkspace({pageNumber:normalPdfPage,onOpenSaveProject,onLocateSourcePath,onChoosePdfRegion}:{
  pageNumber:number;onOpenSaveProject?:()=>void;onChoosePdfRegion?:()=>void;
  onLocateSourcePath?:(preview:SourceScenePreview,pathId:string)=>void;
}) {
  const { view, setView, sourceIds, scopePage, resetSource, history, goBack } = useCanvasPresentation(useShallow((state) => ({
    view: state.view, setView: state.setView, sourceIds: state.sourceIds, scopePage:state.scopePage, resetSource: state.resetSource,
    history: state.history, goBack: state.goBack,
  })));
  const pageNumber=scopePage ?? normalPdfPage;
  usePipingModelSync();
  useSessionStore(useShallow(state => [state.documentKey, state.activeRevisionId, state.pageGraph, state.workingBytes]));
  const pdf=usePdfStore(s=>s.pdfDoc);
  const source = useSourceSceneStore(state => state.preview);
  const validSource = source && isDocumentMutationOwnerCurrent(source.owner);
  useEffect(() => {
    if (source && !validSource && useSourceSceneStore.getState().preview === source) clearSourceScene();
  }, [source, validSource]);
  const currentSource = validSource && sourceIds === null && (source.independentPage || source.scene.pageNumber === pageNumber) ? source : null;

  const wholeSource=currentSource&&currentSource.scene.region.x===0&&currentSource.scene.region.y===0
    &&currentSource.scene.region.width===currentSource.scene.width&&currentSource.scene.region.height===currentSource.scene.height?currentSource:null;

  const [joinOpen, setJoinOpen] = useState(false);
  const [joinBasis, setJoinBasis] = useState<'nts' | 'measured'>('nts');
  const [highlight, setHighlight] = useState<{ row: JoinCandidate; annotations: unknown; source: Uint8Array | null; sourceIds: string[] | null } | null>(null);
  const joinState = useNtsJoinStore();
  const bytes = useSessionStore(state => state.workingBytes ?? state.originalBytes);
  const generation = useSessionStore(getDocumentSessionGeneration);
  const setPipingRenderMode = useCadModelingStore(s => s.setPipingRenderMode);
  const { annotations, data:engineeringData } = useEngineeringInputs();
  const joinGeometry = engineeringData.objects.length ? engineeringData.objects : EMPTY_JOIN_GEOMETRY;
  const scopedJoins = useMemo(() => {
    if (joinState.generation !== generation || joinState.source !== bytes) return [];
    const ids = sourceIds && new Set(sourceIds);
    return visibleNtsJoins(joinState,joinGeometry).filter(j => j.pageNumber === pageNumber
      && (!ids || (ids.has(j.a.annotationId) && ids.has(j.b.annotationId))));
  }, [joinState, joinGeometry, generation, bytes, sourceIds, pageNumber]);
  const hideResolved = useReviewStore((state) => state.hideResolved);
  const {
    scope,
    setScope,
    coordinateRows,
    branchRows,
    restraintRows,
    weightRows,
    dtxrRows,
    selectedNodeNumber,
    setSelectedNodeNumber,
  } = usePipingTableStore(useShallow((state) => ({
    scope: state.scope,
    setScope: state.setScope,
    coordinateRows: state.coordinateRows,
    branchRows: state.branchRows,
    restraintRows: state.restraintRows,
    weightRows: state.weightRows,
    dtxrRows: state.dtxrRows,
    selectedNodeNumber: state.selectedNodeNumber,
    setSelectedNodeNumber: state.setSelectedNodeNumber,
  })));
  const {
    dockOpen,
    set3DDockOpen,
    setHarvestedLoops,
    clear3DWorkspace,
  } = useCadModelingStore(useShallow((state) => ({
    dockOpen: state.dock3d.isOpen,
    set3DDockOpen: state.set3DDockOpen,
    setHarvestedLoops: state.setHarvestedLoops,
    clear3DWorkspace: state.clear3DWorkspace,
  })));

  // The canvas needs rows for every loaded source page, but opening it
  // must not leave the 2D Takeoff inspector on a different scope.
  useEffect(() => {
    const generation = getDocumentSessionGeneration();
    const priorScope = usePipingTableStore.getState().scope;
    setScope('all');
    return () => {
      if (generation === getDocumentSessionGeneration()) setScope(priorScope);
    };
  }, [setScope]);

  // Filter by persisted annotation identities, not labels. Keep edited takeoff rows
  // and their original node numbers. Auxiliary tables may only follow visible nodes.
  const pipingModel = useMemo<FullXmlBuilderModel>(() => {
    if (!sourceIds) return { coordinateRows, branchRows, restraintRows, weightRows, dtxrRows };
    const ids = new Set(sourceIds);
    const visibleCoordinates = coordinateRows.filter((row) => row.annotationId != null && ids.has(row.annotationId));
    const nodes = new Set(visibleCoordinates.map((row) => row.nodeNumber));
    return {
      coordinateRows: visibleCoordinates,
      branchRows: branchRows.filter((row) => nodes.has(row.nodeNumber)),
      restraintRows: restraintRows.filter((row) => nodes.has(row.nodeNumber)),
      weightRows: weightRows.filter((row) => nodes.has(row.nodeNumber)),
      dtxrRows: dtxrRows.filter((row) => nodes.has(row.nodeNumber)),
    };
  }, [coordinateRows, branchRows, restraintRows, weightRows, dtxrRows, sourceIds]);
  const shapes = useMemo(() => {
    const ids = sourceIds && new Set(sourceIds);
    return annotations.filter((annotation) =>
      (ids ? ids.has(annotation.id) : annotation.pageNumber === pageNumber)
      && (!hideResolved || annotation.data?.review?.status !== 'resolved')
      && getCanvasGeometryKind(annotation) === 'shapes',
    );
  }, [annotations, pageNumber, sourceIds, hideResolved]);
  const pipePlan = useMemo(() => {
    if (view !== 'shapes') return [];
    const ids = sourceIds && new Set(sourceIds);
    return annotations.filter(annotation =>
      (ids ? ids.has(annotation.id) : scope === 'all' || annotation.pageNumber === pageNumber)
      && (!hideResolved || annotation.data?.review?.status !== 'resolved')
      && getCanvasGeometryKind(annotation) === 'piping');
  }, [annotations, pageNumber, scope, sourceIds, hideResolved, view]);
  // Closed loops are page-local: never join edges from different PDF pages.
  const profiles = useMemo(() => {
    const byPage = new Map<number, typeof shapes>();
    for (const annotation of shapes) {
      const page = byPage.get(annotation.pageNumber) ?? [];
      page.push(annotation);
      byPage.set(annotation.pageNumber, page);
    }
    return Array.from(byPage.entries()).flatMap(([page, items]) =>
      harvestLoopsFromAnnotations(items).map((loop) => ({ ...loop, id: `${page}:${loop.id}` })),
    );
  }, [shapes]);

  useEffect(() => {
    setHarvestedLoops(profiles);
  }, [profiles, setHarvestedLoops]);
  useEffect(() => clear3DWorkspace, [clear3DWorkspace]);

  const viewButton = 'rounded-md px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 aria-pressed:bg-blue-100 aria-pressed:text-blue-800 dark:text-slate-200 dark:hover:bg-slate-800 dark:aria-pressed:bg-blue-950 dark:aria-pressed:text-blue-200';

  return (
    <>
      <nav aria-label="Canvas navigation" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
        <button type="button" onClick={goBack} aria-label="Back" disabled={!history.length} className={viewButton+' border disabled:opacity-40'}>← Back</button>
        <span aria-current="location">PDF › Canvas › {CANVAS_VIEW_LABELS[view]}</span>
      </nav>
      <div role="toolbar" aria-label="3D views" className="flex shrink-0 flex-wrap items-center gap-1 border-b border-slate-200 bg-white px-3 py-1.5 dark:border-slate-800 dark:bg-slate-900">
        <button type="button" aria-pressed={view === 'piping'} onClick={() => setView('piping')} className={viewButton}>
          {sourceIds ? 'Pipe Runs · Loaded Geometry' : scope === 'all' ? 'Piping · All Pages' : `Piping · Page ${pageNumber}`}
        </button>
        <button type="button" aria-pressed={view === 'shapes'} onClick={() => setView('shapes')} className={viewButton}>
          CAD Shapes
        </button>
        <button type="button" aria-pressed={view === 'modeling'} onClick={() => setView('modeling')} className={viewButton}>
          Extrusion &amp; Embedded 3D
        </button>
        {view === 'shapes' && currentSource && (
          <button type="button" onClick={clearSourceScene} className={viewButton}>Show existing CAD annotations</button>
        )}
        {sourceIds && (
          <button type="button" onClick={resetSource} className={viewButton}>Show all geometry</button>
        )}
        {view === 'piping' && <button type="button" aria-expanded={joinOpen} className={viewButton+' border'}
          onClick={() => {
            setHighlight(null);
            setJoinOpen(!joinOpen);
            if (!joinOpen) setPipingRenderMode('wireframe');
          }}>Auto Join</button>}
        {view === 'piping' && !sourceIds && (
          <div className="ml-auto flex items-center gap-1 rounded-md bg-slate-100 p-0.5 text-[11px] dark:bg-slate-800" role="group" aria-label="3D piping page scope">
            <button
              type="button"
              data-testid="cad3d-scope-all"
              aria-pressed={scope === 'all'}
              onClick={() => setScope('all')}
              className={`rounded px-2 py-0.5 font-medium ${scope === 'all' ? 'bg-white text-blue-700 shadow-xs dark:bg-slate-700 dark:text-blue-200' : 'text-slate-600 dark:text-slate-300'}`}
            >
              All Pages
            </button>
            <button
              type="button"
              data-testid="cad3d-scope-page"
              aria-pressed={scope === 'page'}
              onClick={() => setScope('page')}
              className={`rounded px-2 py-0.5 font-medium ${scope === 'page' ? 'bg-white text-blue-700 shadow-xs dark:bg-slate-700 dark:text-blue-200' : 'text-slate-600 dark:text-slate-300'}`}
            >
              Page {pageNumber}
            </button>
          </div>
        )}
      </div>
      {view === 'piping' ? (
        <>
        {joinOpen && <div role="group" aria-label="Auto Join basis" className="flex shrink-0 flex-wrap gap-1 border-b px-2 py-1">
          <button type="button" aria-pressed={joinBasis === 'nts'} className={viewButton}
            onClick={() => setJoinBasis('nts')}>NTS · sheet</button>
          <button type="button" aria-pressed={joinBasis === 'measured'} className={viewButton}
            onClick={() => { setJoinBasis('measured'); setHighlight(null); }}>Measured · XYZ</button>
        </div>}
        <div hidden={!joinOpen || joinBasis !== 'measured'} className="max-h-[55%] shrink-0 overflow-auto">
          <MeasuredJoinPanel key={generation} />
        </div>
        {joinOpen && joinBasis === 'nts' && <NtsJoinPanel joins={scopedJoins} canUndo={joinState.generation===generation && joinState.source===bytes && joinState.geometry===joinGeometry && !!joinState.previous}
          staleGeometry={joinState.generation===generation && joinState.source===bytes && joinState.geometry!==joinGeometry
            && joinState.joins.some(j=>j.geometryBasis==='canvas-mto')}
          stale={joinState.generation===generation && joinState.source!==bytes && joinState.joins.length>0}
          onOpenSaveProject={onOpenSaveProject}
          onHighlight={row => setHighlight(row ? {row, annotations:joinGeometry, source:bytes, sourceIds} : null)} />}
        <div className="min-h-0 flex-1 p-2 sm:p-3">
          <Piping3DViewer
            model={pipingModel}
            ntsJoins={scopedJoins.filter(join=>join.geometryBasis==='canvas-mto')}
            ntsHighlight={joinOpen && joinBasis === 'nts' && highlight?.row.pageNumber === pageNumber && highlight.annotations === joinGeometry
              && highlight.source === bytes && highlight.sourceIds === sourceIds ? highlight.row : undefined}
            isMainCanvas
            className="h-full"
            selectedNode={selectedNodeNumber}
            onSelectNode={setSelectedNodeNumber}
            harvestedLoopCount={profiles.length}
            onOpenExtrusionDock={() => {
              setView('modeling');
              set3DDockOpen(true);
            }}
          />
        </div>
        </>
      ) : view === 'shapes' ? (
        <>
          <CanvasProjectBackup onOpenSaveProject={onOpenSaveProject} />
          {pdf&&wholeSource ? <Suspense fallback={<p role="status">Loading Canvas V3…</p>}><WholePdfCanvasV3 key={wholeSource.id} document={pdf} source={wholeSource} onLocateSourcePath={onLocateSourcePath}/></Suspense> : <CadShapePreview shapes={shapes} pipes={pipePlan} onChoosePdfRegion={onChoosePdfRegion} />}
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-wrap content-start items-start gap-3 overflow-auto p-2 sm:p-3">
          <Cad3DInspectorSection className="w-full sm:max-w-xs" />
          {dockOpen && <Cad3DViewportDock className="!static max-w-full" />}
        </div>
      )}
    </>
  );
}
