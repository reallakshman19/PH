import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAnnotationStore } from '@/core/annotations/store';
import { harvestLoopsFromAnnotations } from '@/core/cad-modeling/annotationLoops';
import { useCadModelingStore } from '@/core/cad-modeling/store';
import { usePipingTableStore } from '@/core/pipeline-geometry/table-store/pipingTableStore';
import { usePipingModelSync } from '@/core/pipeline-geometry/table-store/usePipingModelSync';
import type { FullXmlBuilderModel } from '@/core/pipeline-geometry/types';
import { useReviewStore } from '@/core/review/store';
import { Cad3DInspectorSection } from '../inspector/Cad3DInspectorSection';
import { Piping3DViewer } from '../inspector/Piping3DViewer';
import { Cad3DViewportDock } from './Cad3DViewportDock';

export default function Cad3DWorkspace({ pageNumber }: { pageNumber: number }) {
  const [view, setView] = useState<'piping' | 'modeling'>('piping');
  usePipingModelSync();

  const annotations = useAnnotationStore((state) => state.annotations);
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

  // Default 3D Piping Canvas to All Pages so its "Piping · All Pages" view is truthful on entry
  useEffect(() => {
    setScope('all');
  }, [setScope]);

  const pipingModel = useMemo<FullXmlBuilderModel>(() => ({
    coordinateRows,
    branchRows,
    restraintRows,
    weightRows,
    dtxrRows,
  }), [coordinateRows, branchRows, restraintRows, weightRows, dtxrRows]);
  const profiles = useMemo(() => harvestLoopsFromAnnotations(annotations.filter(
    (annotation) => annotation.pageNumber === pageNumber
      && (!hideResolved || annotation.data?.review?.status !== 'resolved'),
  )), [annotations, pageNumber, hideResolved]);

  useEffect(() => {
    setHarvestedLoops(profiles);
  }, [profiles, setHarvestedLoops]);
  useEffect(() => clear3DWorkspace, [clear3DWorkspace]);

  const viewButton = 'rounded-md px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 aria-pressed:bg-blue-100 aria-pressed:text-blue-800 dark:text-slate-200 dark:hover:bg-slate-800 dark:aria-pressed:bg-blue-950 dark:aria-pressed:text-blue-200';

  return (
    <>
      <div role="toolbar" aria-label="3D views" className="flex shrink-0 flex-wrap items-center gap-1 border-b border-slate-200 bg-white px-3 py-1.5 dark:border-slate-800 dark:bg-slate-900">
        <button type="button" aria-pressed={view === 'piping'} onClick={() => setView('piping')} className={viewButton}>
          {scope === 'all' ? 'Piping · All Pages' : `Piping · Page ${pageNumber}`}
        </button>
        <button type="button" aria-pressed={view === 'modeling'} onClick={() => setView('modeling')} className={viewButton}>
          Extrusion &amp; Embedded 3D
        </button>
        {view === 'piping' && (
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
        <div className="min-h-0 flex-1 p-2 sm:p-3">
          <Piping3DViewer
            model={pipingModel}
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
      ) : (
        <div className="flex min-h-0 flex-1 flex-wrap content-start items-start gap-3 overflow-auto p-2 sm:p-3">
          <Cad3DInspectorSection className="w-full sm:max-w-xs" />
          {dockOpen && <Cad3DViewportDock className="!static max-w-full" />}
        </div>
      )}
    </>
  );
}
