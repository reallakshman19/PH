import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { DEFAULT_SCALE_CALIBRATION } from '@/core/annotations/calibration';
import { useAnnotationStore } from '@/core/annotations/store';
import { harvestLoopsFromAnnotations } from '@/core/cad-modeling/annotationLoops';
import { useCadModelingStore } from '@/core/cad-modeling/store';
import { extractFullXmlBuilderModel } from '@/core/pipeline-geometry/pipelineModelAggregator';
import { useReviewStore } from '@/core/review/store';
import { Cad3DInspectorSection } from '../inspector/Cad3DInspectorSection';
import { Piping3DViewer } from '../inspector/Piping3DViewer';
import { Cad3DViewportDock } from './Cad3DViewportDock';

export default function Cad3DWorkspace({ pageNumber }: { pageNumber: number }) {
  const [view, setView] = useState<'piping' | 'modeling'>('piping');
  const [selectedNode, setSelectedNode] = useState<number | null>(null);
  const { annotations, pageCalibrations } = useAnnotationStore(useShallow((state) => ({
    annotations: state.annotations,
    pageCalibrations: state.pageCalibrations,
  })));
  const hideResolved = useReviewStore((state) => state.hideResolved);
  const {
    branchName,
    elevation,
    routingMode,
    dockOpen,
    set3DDockOpen,
    setHarvestedLoops,
    clear3DWorkspace,
  } = useCadModelingStore(useShallow((state) => ({
    branchName: state.pipingBranchName,
    elevation: state.pipingElevationZ,
    routingMode: state.pipingRoutingMode,
    dockOpen: state.dock3d.isOpen,
    set3DDockOpen: state.set3DDockOpen,
    setHarvestedLoops: state.setHarvestedLoops,
    clear3DWorkspace: state.clear3DWorkspace,
  })));

  const pipingModel = useMemo(() => extractFullXmlBuilderModel(
    annotations,
    (page) => pageCalibrations[page] ?? DEFAULT_SCALE_CALIBRATION,
    { branchName, defaultElevationZ: elevation, routingMode },
  ), [annotations, pageCalibrations, branchName, elevation, routingMode]);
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
          Piping · All Pages
        </button>
        <button type="button" aria-pressed={view === 'modeling'} onClick={() => setView('modeling')} className={viewButton}>
          Extrusion &amp; Embedded 3D
        </button>
      </div>
      {view === 'piping' ? (
        <div className="min-h-0 flex-1 p-2 sm:p-3">
          <Piping3DViewer
            model={pipingModel}
            isMainCanvas
            className="h-full"
            selectedNode={selectedNode}
            onSelectNode={setSelectedNode}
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
