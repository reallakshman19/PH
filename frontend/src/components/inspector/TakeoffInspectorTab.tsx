import { openSourceCadPreview } from '@/adapters/pdf-renderer/openSourceCadPreview';
import React, { useCallback, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAnnotationStore } from '@/core/annotations/store';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent } from '@/core/session/mutationOwner';
import { getCanvasGeometryKind, useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import { commitVectorPort } from '@/core/cad-modeling/commitVectorPort';
import { usePdfStore } from '@/core/session/pdfStore';
import { useEditorStore } from '@/core/editor/store';
import { useCalloutStore } from '@/core/callout/store';
import { usePipingTableStore } from '@/core/pipeline-geometry/table-store/pipingTableStore';
import { usePipingModelSync } from '@/core/pipeline-geometry/table-store/usePipingModelSync';
import { getPageViewportHeight } from '@/core/pages/pageGraph';
import { useCadModelingStore, type VectorRegionPortOptions } from '@/core/cad-modeling/store';
import { portPdfPageVectorsToAnnotations, type VectorPortTargetMode } from '@/adapters/pdf-renderer/pdfVectorToCanvasService';
import { PipingTableGrid } from './PipingTableGrid';
import {
  computeTakeoffSummary,
  generateTakeoffCsv,
} from '@/core/annotations/takeoffExport';
import { resolvePageDisplayCalibration } from '@/core/annotations/calibration';
import { useEngineeringInputs } from '@/core/engineering-workspace/inputs';
import {
  addEngineeringObjects, beginEngineeringTrace, cancelEngineeringTrace,
  editEngineeringObjects, engineeringDataStale, setEngineeringCalibration,
  undoEngineeringBatch, useEngineeringStore,
} from '@/core/engineering-workspace/store';
import type { PdfAnnotation } from '@/core/annotations/types';
import { selectLegacyEngineeringCandidates } from '@/core/engineering-workspace/projectCodec';
import type { DocumentMutationOwner } from '@/core/session/mutationOwner';
import {
  buildBranchAnnotationData,
  deriveNextBranchTag,
  deriveNextStartNodeNumber,
} from '@/core/pipeline-geometry/branchHelpers';
import { STANDARD_ASME_PIPE_SPECS, type PipelineRoutingMode } from '@/core/pipeline-geometry/types';
import type { BranchDraftSpec, TableKind } from '@/core/pipeline-geometry/table-store/types';
import {
  serializeXmlBuilderTablesToTsv,
  createXmlBuilderLaunchUrl,
  parseXmlBuilderBaseUrl,
} from '@/core/pipeline-geometry/pipelineModelAggregator';
import { buildDirectCaesarXmlFromTables } from '@/core/pipeline-geometry/caesar-engine/customInputXmlWriter';
import { Button } from '@/components/ui/Button';
import {
  Download,
  Ruler,
  Copy,
  Check,
  Code2,
  TableProperties,
  ExternalLink,
  FileCode,
  ScanLine,
  Crop,
  Layers,
  Waypoints,
  ScanText,
  Wand2,
} from 'lucide-react';
import { ScaleCalibrationDialog } from '@/components/dialogs/ScaleCalibrationDialog';

type EngineeringToolPanel = 'all' | 'takeoff' | 'branches' | 'port';

export const TakeoffInspectorTab: React.FC<{
  mode?: EngineeringToolPanel;
  onAddGeometry?:()=>void;
  onPortRegion?: (options: VectorRegionPortOptions) => void;
  onCanvasOpened?: () => void;
}> = ({ mode = 'all', onPortRegion, onCanvasOpened,onAddGeometry }) => {
  const showTakeoff = mode === 'all' || mode === 'takeoff';
  const showPort = mode === 'all' || mode === 'port';
  const showBranches = mode === 'all' || mode === 'branches';
  usePipingModelSync();
  const [showCalibrationDialog, setShowCalibrationDialog] = useState(false);
  const [showAddBranchForm, setShowAddBranchForm] = useState(false);
  const [newBranchTag, setNewBranchTag] = useState('/CUSTOM-4"-PIPE/B2');
  const [newBranchBoreMm, setNewBranchBoreMm] = useState(100);
  const [newBranchWallMm, setNewBranchWallMm] = useState(6.02);
  const [newBranchP1, setNewBranchP1] = useState(16);
  const [newBranchT1, setNewBranchT1] = useState(150);
  const [newBranchFluidDensity, setNewBranchFluidDensity] = useState(1000);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [startNode] = useState(100);
  const {
    pipingBranchName: branchName,
    pipingElevationZ: elevationZ,
    pipingRoutingMode: routingMode,
    setPipingBranchName: setBranchName,
    setPipingElevationZ: setElevationZ,
    setPipingRoutingMode: setRoutingMode,
    vectorRoiStatus,
    vectorLayersDetected,
    setVectorRoiStatus,
    setVectorLayersDetected,
    rasterTraceStatus,
    setRasterTraceStatus,
    lastRasterRegionRect,
    setLastRasterRegionRect,
    rasterThresholdMethod,
    setRasterThresholdMethod,
    rasterRdpEpsilonPx,
    setRasterRdpEpsilonPx,
    rasterMinLengthPx,
    setRasterMinLengthPx,
  } = useCadModelingStore(
    useShallow((state) => ({
      pipingBranchName: state.pipingBranchName,
      pipingElevationZ: state.pipingElevationZ,
      pipingRoutingMode: state.pipingRoutingMode,
      setPipingBranchName: state.setPipingBranchName,
      setPipingElevationZ: state.setPipingElevationZ,
      setPipingRoutingMode: state.setPipingRoutingMode,
      vectorRoiStatus: state.vectorRoiStatus,
      vectorLayersDetected: state.vectorLayersDetected,
      setVectorRoiStatus: state.setVectorRoiStatus,
      setVectorLayersDetected: state.setVectorLayersDetected,
      rasterTraceStatus: state.rasterTraceStatus,
      setRasterTraceStatus: state.setRasterTraceStatus,
      lastRasterRegionRect: state.lastRasterRegionRect,
      setLastRasterRegionRect: state.setLastRasterRegionRect,
      rasterThresholdMethod: state.rasterThresholdMethod,
      setRasterThresholdMethod: state.setRasterThresholdMethod,
      rasterRdpEpsilonPx: state.rasterRdpEpsilonPx,
      setRasterRdpEpsilonPx: state.setRasterRdpEpsilonPx,
      rasterMinLengthPx: state.rasterMinLengthPx,
      setRasterMinLengthPx: state.setRasterMinLengthPx,
    })),
  );
  const [editableCanvasObjects, setEditableCanvasObjects] = useState(false);
  const [portMode, setPortMode] = useState<VectorPortTargetMode>('pipe');
  const [portIncludeLabels, setPortIncludeLabels] = useState(false);
  const generation = useSessionStore(getDocumentSessionGeneration);
  const [selection, setSelection] = useState<{ generation: number; ids: ReadonlySet<string> }>();
  const [portAttachBranchTags, setPortAttachBranchTags] = useState(true);
  const [portSelectedLayer, setPortSelectedLayer] = useState('');
  const [portBusy, setPortBusy] = useState(false);
  const pdfDoc = usePdfStore((state) => state.pdfDoc);
  const pageGraph = useSessionStore((state) => state.pageGraph);
  const {
    scope,
    setScope,
    invertYAxis,
    setInvertYAxis,
    activeTableTab,
    selectedNode,
    setSelectedNode,
    coordinateRows,
    branchRows,
    restraintRows,
    weightRows,
    dtxrRows,
    syncFromAnnotations,
    computeAnnotationPatches,
    clearDirtyCells,
    setActiveBranchDraft,
    getFullModel,
  } = usePipingTableStore(
    useShallow((state) => ({
      scope: state.scope,
      setScope: state.setScope,
      invertYAxis: state.invertYAxis,
      setInvertYAxis: state.setInvertYAxis,
      activeTableTab: state.activeTableTab,
      selectedNode: state.selectedNodeNumber,
      setSelectedNode: state.setSelectedNodeNumber,
      coordinateRows: state.coordinateRows,
      branchRows: state.branchRows,
      restraintRows: state.restraintRows,
      weightRows: state.weightRows,
      dtxrRows: state.dtxrRows,
      syncFromAnnotations: state.syncFromAnnotations,
      computeAnnotationPatches: state.computeAnnotationPatches,
      clearDirtyCells: state.clearDirtyCells,
      setActiveBranchDraft: state.setActiveBranchDraft,
      getFullModel: state.getFullModel,
    })),
  );
  const currentPage = useSessionStore((state) => state.viewState.currentPage);
  const totalPages = useSessionStore((state) => state.pageCount || 1);

  const setActiveTool = useEditorStore((state) => state.setActiveTool);
  const setActiveMode = useEditorStore((state) => state.setActiveMode);
  const setCalloutActiveTool = useCalloutStore((state) => state.setActiveTool);

  const { annotations, pageCalibrations, legacy, data:engineeringData } = useEngineeringInputs();
  const { previous, bytes:boundBytes, generation:storedGeneration } = useEngineeringStore(useShallow(state=>({
    previous:state.previous, bytes:state.bytes, generation:state.generation,
  })));
  const sourceBytes=useSessionStore(state=>state.workingBytes ?? state.originalBytes);
  const staleEngineering = engineeringDataStale(sourceBytes);
  const [engineeringStatus,setEngineeringStatus]=useState('');
  const [publishDraft,setPublishDraft]=useState<{owner:DocumentMutationOwner; data:typeof engineeringData; annotations:PdfAnnotation[]; preview:string}|null>(null);
  const selectedAnnotationIds=useMemo(()=>{
    const id=coordinateRows.find(row=>row.nodeNumber===selectedNode)?.annotationId;
    return id && engineeringData.objects.some(item=>item.id===id) ? [id] : [];
  },[coordinateRows,selectedNode,engineeringData]);
  const report=(error:unknown)=>setEngineeringStatus(error instanceof Error ? error.message : String(error));

  const getPageCalibration = useCallback(
    (page: number) => pageCalibrations[page],
    [pageCalibrations],
  );
  const currentCalibration = resolvePageDisplayCalibration(
    pageCalibrations[currentPage],
    annotations,
    currentPage,
  );

  const filteredAnnotations = useMemo(() => {
    if (mode === 'takeoff') {
      // Keep intentionally marked legacy takeoff data readable until it is copied.
      // A normal PDF line, text frame or callout is not an MTO object.
      const objects = engineeringData.objects.length ? engineeringData.objects : annotations.filter(annotation => {
        const { data, type } = annotation;
        if (data.nativeSourceRef || data.nativeAppearanceImported || data.nativeOriginalName || data.nativeInterop) return false;
        if (type === 'area-takeoff' || type === 'perimeter-takeoff') return getCanvasGeometryKind(annotation) !== null;
        return getCanvasGeometryKind(annotation) === 'piping' &&
          (data.isPipeRun === true || (typeof data.branchName === 'string' && data.branchName.trim().length > 0));
      });
      return objects.filter(item=>scope==='all'||item.pageNumber===currentPage);
    }
    if (scope === 'page') {
      return annotations.filter((a) => a.pageNumber === currentPage);
    }
    return annotations;
  }, [annotations, engineeringData.objects, mode, scope, currentPage]);

  const summary = useMemo(() => {
    return computeTakeoffSummary(filteredAnnotations, getPageCalibration);
  }, [filteredAnnotations, getPageCalibration]);

  const canvasKindById = useMemo(() => new Map(filteredAnnotations.map((annotation) => [
    annotation.id, getCanvasGeometryKind(annotation),
  ])), [filteredAnnotations]);
  // Labels can change or be shared by another page. Keep the actual checked members.
  const checkedIds = selection?.generation === generation ? selection.ids : undefined;
  const checkedAnnotations = useMemo(
    () => filteredAnnotations.filter(annotation => checkedIds?.has(annotation.id)),
    [filteredAnnotations, checkedIds],
  );
  const checkedSummary = useMemo(
    () => computeTakeoffSummary(checkedAnnotations, getPageCalibration),
    [checkedAnnotations, getPageCalibration],
  );
  const checkedGeometry = checkedAnnotations.filter(annotation => canvasKindById.get(annotation.id));
  const checkedKinds = new Set(checkedGeometry.map(annotation => canvasKindById.get(annotation.id)));
  const checkedKind = checkedKinds.size === 1 ? canvasKindById.get(checkedGeometry[0].id) : null;
  const checkedRows = summary.groups.filter(group => group.annotationIds.every(id => checkedIds?.has(id))).length;
  const checkMembers = (ids: string[], checked: boolean) => setSelection(previous => {
    const next = new Set(previous?.generation === generation ? previous.ids : []);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    return { generation, ids: next };
  });
  const showCheckedInCanvas = () => {
    if (!checkedKind || staleEngineering || getDocumentSessionGeneration() !== generation) return;
    useCanvasPresentation.getState().showGeometry(
      checkedGeometry.map(annotation => annotation.id), checkedKind,
      scope === 'page' ? currentPage : undefined,
    );
    onCanvasOpened?.();
  };
  const autoBranchTags = portMode === 'pipe' && portAttachBranchTags;

  const fullModel = getFullModel();
  void [coordinateRows, branchRows, restraintRows, weightRows, dtxrRows];

  const handleApplyTableToSheet = () => {
    try {
      if (!engineeringData.objects.length) throw new Error('Existing PDF markup is read-only in MTO. Port geometry to Canvas before editing it.');
      const patches = computeAnnotationPatches([...engineeringData.objects], getPageCalibration);
      if (!patches.length) throw new Error('No editable Canvas geometry corresponds to those table cells.');
      editEngineeringObjects(captureDocumentMutationOwner(), patches);
      clearDirtyCells();
      setEngineeringStatus('Table edits applied to Canvas/MTO only.');
    } catch (error) { report(error); }
  };

  const handleResetFromSheet = () => {
    clearDirtyCells();
    syncFromAnnotations(
      annotations,
      getPageCalibration,
      {
        branchName,
        startNodeNumber: startNode,
        defaultElevationZ: elevationZ,
        routingMode,
        invertYAxis,
        getPageHeightPt: (page) => getPageViewportHeight(pageGraph, page),
      },
      currentPage,
    );
  };

  const openAddBranchDrawer = () => {
    setNewBranchTag(deriveNextBranchTag(branchName, annotations));
    setShowAddBranchForm(true);
  };

  const buildDraftFromForm = (): BranchDraftSpec => ({
    branchName: newBranchTag.trim() || deriveNextBranchTag(branchName, annotations),
    elevationZ,
    routingMode,
    startNodeNumber: deriveNextStartNodeNumber(annotations),
    boreMm: newBranchBoreMm,
    wallThickness: newBranchWallMm,
    p1: newBranchP1,
    t1: newBranchT1,
    fluidDensity: newBranchFluidDensity,
  });

  const activatePipeDrawing = () => {
    try {
      // The annotation draft tool is only a gesture front end: its commit
      // target is captured before the first point and fenced to this source.
      if (sourceBytes) beginEngineeringTrace(captureDocumentMutationOwner());
      setCalloutActiveTool('select');
      setActiveMode('draw');
      setActiveTool('perimeter-takeoff');
    } catch (error) { report(error); }
  };

  const handleDrawNewBranchRun = () => {
    const draft = buildDraftFromForm();
    setActiveBranchDraft(draft);
    setBranchName(draft.branchName);
    activatePipeDrawing();
    setShowAddBranchForm(false);
  };

  const handleAssignBranchToSelected = () => {
    if (!selectedAnnotationIds.length) return;
    const draft = buildDraftFromForm();
    const patchData = buildBranchAnnotationData(draft, currentCalibration);
    try {
      editEngineeringObjects(captureDocumentMutationOwner(), selectedAnnotationIds.map(id=>({
        id, patch:{data:{...patchData,isPipeRun:true}},
      })));
      setShowAddBranchForm(false);
    } catch (error) { report(error); }
  };

  const tsvTables = useMemo(() => {
    return serializeXmlBuilderTablesToTsv(fullModel);
  }, [fullModel]);

  const handleCopyTableTsv = async (tab: TableKind) => {
    let tsv = '';
    if (tab === 'coordinates') tsv = tsvTables.coordinateRows;
    else if (tab === 'branches') tsv = tsvTables.branchRows;
    else if (tab === 'restraints') tsv = tsvTables.restraintRows;
    else if (tab === 'weights') tsv = tsvTables.weightRows;
    else if (tab === 'dtxr') tsv = tsvTables.dtxrRows;

    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(tsv);
      }
      setCopiedKey(tab);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // Fallback
    }
  };

  const handleDownloadCaesarXml = () => {
    const xml = buildDirectCaesarXmlFromTables(fullModel, { autoBend: true, autoTee: true });
    const blob = new Blob([xml], { type: 'application/xml;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute(
      'download',
      `caesar_ii_model_${scope === 'page' ? `page_${currentPage}` : 'all'}.xml`,
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const xmlBuilderBase = parseXmlBuilderBaseUrl(import.meta.env.VITE_XML_BUILDER_URL);
  const handleLaunchXmlBuilder = () => {
    if (!xmlBuilderBase) return;
    const launchUrl = createXmlBuilderLaunchUrl(fullModel, xmlBuilderBase);
    window.open(launchUrl, '_blank', 'noopener,noreferrer');
  };

  const handleExportCsv = (checkedOnly = false) => {
    const csvContent = generateTakeoffCsv(checkedOnly ? checkedSummary : summary);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute(
      'download',
      `takeoff_${checkedOnly ? 'checked_' : 'summary_'}${scope === 'page' ? `page_${currentPage}` : 'all_pages'}.csv`,
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleStampScheduleToSheet = () => {
    const tableId = `takeoff-table-${Date.now()}`;
    const scheduleHeader = 'QUANTITY TAKEOFF / BILL OF MATERIALS';
    const lines = [
      scheduleHeader,
      '------------------------------------------------',
      'ITEM / TYPE               QTY   LENGTH    AREA',
      '------------------------------------------------',
    ];
    for (const g of summary.groups) {
      const typeStr = (g.label || g.type).padEnd(24).slice(0, 24);
      const qtyStr = String(g.count).padStart(4);
      const lenStr = (g.totalLengthReal > 0 ? `${g.totalLengthReal.toFixed(1)} ${g.unit}` : '-').padStart(9);
      const areaStr = (g.totalAreaReal > 0 ? `${g.totalAreaReal.toFixed(1)} ${g.unit}²` : '-').padStart(9);
      lines.push(`${typeStr} ${qtyStr} ${lenStr} ${areaStr}`);
    }
    lines.push('------------------------------------------------');
    lines.push(
      `TOTAL ITEMS: ${summary.totalItemCount} | LINEAR: ${
        summary.totalLinearLength > 0 ? `${summary.totalLinearLength.toFixed(1)} ${summary.unit}` : '-'
      }`,
    );

    setPublishDraft({owner:captureDocumentMutationOwner(),data:engineeringData,preview:lines.join('\n'),annotations:[{
      id: tableId,
      type: 'textbox',
      pageNumber: currentPage,
      rect: { x: 50, y: 50, width: 340, height: Math.max(120, lines.length * 16) },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      data: {
        text: lines.join('\n'),
        fontSize: 10,
        fontFamily: 'monospace',
        backgroundColor: '#ffffff',
        borderColor: '#0f172a',
        borderWidth: 1.5,
        opacity: 0.95,
      },
    }]});
  };

  const legacyCandidates = useMemo(()=>selectLegacyEngineeringCandidates(legacy),[legacy]);
  const checkedIdSet = new Set(checkedGeometry.map(annotation => annotation.id));
  const checkedObjects = engineeringData.objects.filter(item=>checkedIdSet.has(item.id));
  const previewGeometryPublish = () => {
    const owner=captureDocumentMutationOwner();
    const annotations=checkedObjects.map(item=>({
      id:crypto.randomUUID(),type:item.type,pageNumber:item.pageNumber,rect:item.rect,
      createdAt:Date.now(),updatedAt:Date.now(),data:item.data,
    }));
    setPublishDraft({owner,data:engineeringData,annotations,
      preview:checkedObjects.map(item=>`Page ${item.pageNumber} · ${item.type} · ${item.data.branchName ?? item.id}`).join('\n')});
  };

  return (
    <div className="flex flex-col h-full overflow-y-auto p-4 space-y-4" data-testid="takeoff-inspector-tab">
      <div className="space-y-1 rounded border p-2 text-xs dark:border-slate-700">
        <div data-testid="engineering-object-count">{engineeringData.objects.length} Canvas/MTO objects</div>
        {showTakeoff&&onAddGeometry&&<button type="button" className="mb-1 rounded border px-2 py-1 font-semibold" onClick={onAddGeometry}>Select drawing geometry</button>}
        <p>{engineeringData.objects.length ? 'Totals use Canvas/MTO geometry. Normal PDF markup is not included.'
          : 'Existing PDF markup is shown for reference only until you port or trace Canvas geometry.'}</p>
        {staleEngineering && <p role="alert">Canvas/MTO data belongs to an earlier PDF revision and will not be applied here.</p>}
        <button type="button" className="rounded border px-2 py-1 disabled:opacity-40"
          disabled={!previous.length || boundBytes!==sourceBytes || storedGeneration!==generation}
          onClick={()=>{undoEngineeringBatch(); clearDirtyCells(); setEngineeringStatus('Last Canvas/MTO batch undone.');}}>Undo Canvas batch</button>
        {!engineeringData.objects.length && !staleEngineering && !!legacyCandidates.length && <button type="button"
          className="rounded border px-2 py-1" onClick={()=>{
            try {
              const items=addEngineeringObjects(captureDocumentMutationOwner(),legacyCandidates,'legacy-copy');
              setEngineeringStatus(`Copied ${items.length} older imported objects. Existing PDF markup was left unchanged.`);
            } catch (error) { report(error); }
          }}>Copy {legacyCandidates.length} older ported objects to Canvas</button>}
        {engineeringStatus && <p role="status">{engineeringStatus}</p>}
      </div>
      {publishDraft && <section aria-label="Publish preview" className="space-y-2 rounded border p-2 text-xs dark:border-slate-700">
        <p>Publish {publishDraft.annotations.length} reviewed item(s) to Normal PDF? This creates separate editable PDF annotations.</p>
        <pre className="max-h-44 overflow-auto whitespace-pre-wrap">{publishDraft.preview}</pre>
        <button type="button" className="rounded border px-2 py-1" onClick={()=>setPublishDraft(null)}>Cancel publish</button>
        <button type="button" className="rounded border px-2 py-1" onClick={()=>{
          const draft=publishDraft; setPublishDraft(null);
          if (!isDocumentMutationOwnerCurrent(draft.owner) || draft.data!==engineeringData) {
            setEngineeringStatus('The PDF or Canvas data changed. Review a fresh publish preview.'); return;
          }
          void useAnnotationStore.getState().addManyAnnotations(draft.annotations,'Publish Canvas/MTO items to PDF').then(ok=>
            setEngineeringStatus(ok ? 'Selected items published to PDF.' : 'No items were published.')).catch(report);
        }}>Confirm Publish to PDF</button>
      </section>}
      {/* Header & Scope Filter */}
      {(showTakeoff || showBranches) && <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200">
            {mode === "takeoff" ? "MTO Takeoff" : mode === "branches" ? "Branches & exports" : "Quantity Takeoff & Piping Stress"}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {mode === "takeoff" ? "Quantities from drawing geometry, not a scanned material table." : "CAESAR II / XML Builder integration suite"}
          </p>
        </div>
        <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-md">
          <button
            type="button"
            aria-pressed={scope === 'page'}
            onClick={() => setScope('page')}
            className={`px-2 py-1 text-[11px] font-medium rounded ${
              scope === 'page'
                ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
            }`}
          >
            Page {currentPage}
          </button>
          <button
            type="button"
            aria-pressed={scope === 'all'}
            onClick={() => setScope('all')}
            className={`px-2 py-1 text-[11px] font-medium rounded ${
              scope === 'all'
                ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
            }`}
          >
            All Pages
          </button>
        </div>
      </div>}

      {/* Summary KPI Cards */}
      {(showTakeoff) && <div className="grid grid-cols-3 gap-2">
        <div className="p-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60">
          <span className="block text-[10px] font-semibold text-blue-700 dark:text-blue-300 uppercase">
            Total Items
          </span>
          <span className="text-base font-bold text-blue-950 dark:text-blue-100">
            {summary.totalItemCount}
          </span>
        </div>
        <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60">
          <span className="block text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 uppercase">
            Linear Total
          </span>
          <span className="text-sm font-bold text-emerald-950 dark:text-emerald-100 truncate block">
            {summary.totalLinearLength > 0 ? `${summary.totalLinearLength.toLocaleString()} ${summary.unit}` : '-'}
          </span>
        </div>
        <div className="p-2.5 rounded-lg bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-900/60">
          <span className="block text-[10px] font-semibold text-purple-700 dark:text-purple-300 uppercase">
            Pipe Nodes
          </span>
          <span className="text-sm font-bold text-purple-950 dark:text-purple-100 truncate block">
            {fullModel.coordinateRows.length}
          </span>
        </div>
      </div>}

      {/* Scale Status Banner */}
      {(showTakeoff || showPort) && <div className="flex items-center justify-between p-2 rounded-md bg-slate-100 dark:bg-slate-800/80 text-xs text-slate-700 dark:text-slate-300">
        <div className="flex items-center gap-1.5 truncate">
          <Ruler className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
          <span className="truncate">Scale: 1:{currentCalibration.scaleRatio} ({currentCalibration.unit})</span>
        </div>
        <button
          type="button"
          onClick={() => setShowCalibrationDialog(true)}
          className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline shrink-0"
        >
          Change
        </button>
      </div>}

      {/* Layer 1-3: PDF Vector-to-Canvas Porting Card */}
      {(showPort) && <div
        data-testid="pdf-vector-port-panel"
        className="p-2.5 rounded-lg border border-cyan-200 dark:border-cyan-900/60 bg-cyan-50/60 dark:bg-cyan-950/20 space-y-2"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <ScanLine className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
            <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-900 dark:text-cyan-200">
              PDF Vector Port
            </span>
          </div>
          <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-0.5 rounded border border-cyan-200 dark:border-cyan-800 text-[10px]">
            <button
              type="button"
              onClick={() => setPortMode('pipe')}
              aria-pressed={portMode === 'pipe'}
              className={`px-1.5 py-0.5 rounded font-medium ${
                portMode === 'pipe'
                  ? 'bg-cyan-600 text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Pipe Runs
            </button>
            <button
              type="button"
              onClick={() => { setPortMode('cad'); setEditableCanvasObjects(false); }}
              aria-pressed={portMode === 'cad'}
              className={`px-1.5 py-0.5 rounded font-medium ${
                portMode === 'cad'
                  ? 'bg-cyan-600 text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              CAD Shapes
            </button>
          </div>
        </div>

        <p className="text-[11px] text-slate-600 dark:text-slate-300">
          {portMode === 'pipe'
            ? 'Choose PDF region opens the crop workspace. Port Page places editable PDF pipe annotations. Review routing and dimensions before use.'
            : 'Compare source paths with the PDF. Save CAD edits in the project ZIP. No piping model is generated.'}
        </p>
        <div className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300">
          {(portMode === 'pipe' || editableCanvasObjects) && <label className="inline-flex items-center gap-1 cursor-pointer">
            <input
              type="checkbox"
              checked={portIncludeLabels}
              onChange={(e) => setPortIncludeLabels(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Copy PDF text labels (2D only)</span>
          </label>}
          {portMode === 'pipe' && <label className="inline-flex items-center gap-1 cursor-pointer">
            <input
              type="checkbox"
              checked={portAttachBranchTags}
              onChange={(e) => setPortAttachBranchTags(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Auto Branch Tags</span>
          </label>}
        </div>

        {portMode === 'cad' && <label className="flex items-center gap-1 text-[11px]">
          <input type="checkbox" checked={editableCanvasObjects} onChange={e => setEditableCanvasObjects(e.target.checked)} />
          Convert to editable Canvas objects
        </label>}

        {(portMode === 'pipe' || editableCanvasObjects) && vectorLayersDetected.length > 0 && (
          <div className="flex items-center gap-1.5 text-[11px]">
            <Layers className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0" />
            <select
              aria-label="Filter PDF Vector Layer"
              value={portSelectedLayer}
              onChange={(e) => setPortSelectedLayer(e.target.value)}
              className="w-full text-[11px] rounded border border-cyan-200 dark:border-cyan-800 bg-white dark:bg-slate-900 px-1.5 py-0.5"
            >
              <option value="">All PDF Layers ({vectorLayersDetected.length})</option>
              {vectorLayersDetected.map((layer) => (
                <option key={layer} value={layer}>
                  {layer}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-2 gap-1.5">
          <Button
            type="button"
            variant="secondary"
            data-testid="port-page-vectors-btn"
            disabled={!pdfDoc || portBusy}
            onClick={() => {
              if (!pdfDoc || portBusy) return;
              const owner = captureDocumentMutationOwner();
              setPortBusy(true);
              setRasterTraceStatus('idle');
              setLastRasterRegionRect(null);
              setVectorRoiStatus(null);
              void (async () => {
                try {
                  const page = await pdfDoc.getPage(currentPage);
                  if (portMode === 'cad' && !editableCanvasObjects) {
                    const scene = await openSourceCadPreview(pdfDoc, page, owner);
                    if (scene) {
                      setVectorRoiStatus('CAD preview ready. No annotations were added.');
                      onCanvasOpened?.();
                    }
                    return;
                  }
                  const activePageId = pageGraph?.pages[currentPage - 1]?.pageId;
                  const res = await portPdfPageVectorsToAnnotations(page, {
                    mode: portMode,
                    pageId: activePageId,
                    calibration: currentCalibration,
                    extract: {
                      includeLayers: portSelectedLayer ? [portSelectedLayer] : undefined,
                      includeTextAnchors: portIncludeLabels || autoBranchTags,
                    },
                    import: {
                      importTextLabels: portIncludeLabels,
                    },
                    attachBranchLabels: autoBranchTags,
                  });
                  if (!isDocumentMutationOwnerCurrent(owner)) return;
                  if (res.layersDetected.length > 0) {
                    setVectorLayersDetected(res.layersDetected);
                  }
                  if (res.annotations.length > 0) {
                    const result = commitVectorPort(owner, res.annotations, portMode);
                    if (result !== 'committed') {
                      if (result === 'no-geometry') setVectorRoiStatus('No geometry for the selected Canvas mode was found.');
                      return;
                    }
                    onCanvasOpened?.();
                    setVectorRoiStatus(
                      `Ported ${res.stats.polylinesCreated} polylines, ${res.stats.linesCreated} lines, ${res.stats.rectsCreated} rects, ${res.stats.polygonsCreated} polygons (${res.attachedBranchCount} tagged)`,
                    );
                  } else if (res.isRasterOnlyLikely) {
                    setVectorRoiStatus(
                      `Scanned/raster PDF (${res.imageXObjectCount} image(s), 0 vectors). Use Polyline or OCR.`,
                    );
                  } else {
                    setVectorRoiStatus('No vector geometry detected on current page.');
                  }
                } catch (err) {
                  if (isDocumentMutationOwnerCurrent(owner)) setVectorRoiStatus(err instanceof Error ? err.message : 'PDF vector port failed.');
                } finally {
                  setPortBusy(false);
                }
              })();
            }}
            className="flex items-center justify-center gap-1 text-[11px] py-1"
            title={portMode === 'cad' && !editableCanvasObjects ? 'Preview source CAD paths without modifying the PDF' : 'Extract editable vector lines, polylines, and tags from this PDF page'}
          >
            <ScanLine className="w-3 h-3" />
            <span>{portBusy ? 'Porting...' : 'Port Page'}</span>
          </Button>

          <Button
            type="button"
            variant="secondary"
            data-testid="port-region-vectors-btn"
            disabled={!pdfDoc || portBusy || !onPortRegion}
            onClick={() => onPortRegion?.({
              mode:portMode,
              editableCanvasObjects,
              includeTextLabels:portIncludeLabels,
              attachBranchLabels:autoBranchTags,
              ...(portSelectedLayer ? {selectedLayer:portSelectedLayer} : {}),
            })}
            className="flex items-center justify-center gap-1 text-[11px] py-1"
            title="Open the workspace where you can draw or choose a PDF region"
          >
            <Crop className="w-3 h-3" />
            <span>Choose PDF region</span>
          </Button>
        </div>

        {vectorRoiStatus && (
          <div
            data-testid="vector-port-status"
            className="text-[11px] px-2 py-1 rounded bg-white/80 dark:bg-slate-900/80 border border-cyan-200/80 dark:border-cyan-800/80 text-slate-700 dark:text-slate-300 space-y-1.5"
          >
            <div>{vectorRoiStatus}</div>

            {/* ── Layer 5 & 6: ROI + Tuning + Auto-trace primary action ── */}
            {(vectorRoiStatus.includes('Scanned/raster') ||
              vectorRoiStatus.includes('Auto-trace found no')) && (
              <div className="space-y-1.5 pt-0.5">
                {lastRasterRegionRect && (
                  <div className="flex items-center justify-between text-[10px] px-1.5 py-0.5 rounded bg-cyan-50 dark:bg-cyan-950/50 border border-cyan-200 dark:border-cyan-800 text-cyan-800 dark:text-cyan-200">
                    <span>
                      ROI: {Math.round(lastRasterRegionRect.width)}×{Math.round(lastRasterRegionRect.height)} pt
                    </span>
                    <button
                      type="button"
                      data-testid="raster-clear-roi-btn"
                      onClick={() => setLastRasterRegionRect(null)}
                      className="underline hover:text-cyan-950 dark:hover:text-white"
                    >
                      Use Full Page
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-1 text-[10px]">
                  <select
                    aria-label="Raster Threshold Method"
                    data-testid="raster-method-select"
                    value={rasterThresholdMethod}
                    onChange={(e) => setRasterThresholdMethod(e.target.value as 'otsu' | 'bradley')}
                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1 py-0.5"
                    title="Otsu works best for clean scans; Bradley handles uneven shadows"
                  >
                    <option value="otsu">Otsu</option>
                    <option value="bradley">Bradley</option>
                  </select>
                  <select
                    aria-label="Raster Simplification Tolerance"
                    data-testid="raster-rdp-select"
                    value={String(rasterRdpEpsilonPx)}
                    onChange={(e) => setRasterRdpEpsilonPx(Number(e.target.value))}
                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1 py-0.5"
                    title="Polyline vertex simplification tolerance (RDP pixels)"
                  >
                    <option value="0.8">Fine 0.8px</option>
                    <option value="1.5">Bal 1.5px</option>
                    <option value="3">Clean 3px</option>
                  </select>
                  <select
                    aria-label="Raster Minimum Segment Length"
                    data-testid="raster-minlen-select"
                    value={String(rasterMinLengthPx)}
                    onChange={(e) => setRasterMinLengthPx(Number(e.target.value))}
                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1 py-0.5"
                    title="Ignore traced marks shorter than this pixel length"
                  >
                    <option value="10">Min 10px</option>
                    <option value="20">Min 20px</option>
                    <option value="40">Min 40px</option>
                  </select>
                </div>

                {/* Primary: 1-click auto-trace */}
                <Button
                  type="button"
                  variant="primary"
                  data-testid="raster-autotrace-btn"
                  disabled={!pdfDoc || portBusy || rasterTraceStatus === 'rasterizing' || rasterTraceStatus === 'tracing'}
                  onClick={() => {
                    if (!pdfDoc || portBusy) return;
                    setPortBusy(true);
                    setRasterTraceStatus('rasterizing');
                    setVectorRoiStatus(
                      lastRasterRegionRect
                        ? 'Auto-tracing: Rasterizing cropped region…'
                        : 'Auto-tracing: Rasterizing page…',
                    );
                    const owner = captureDocumentMutationOwner();
                    void (async () => {
                      try {
                        const page = await pdfDoc.getPage(currentPage);
                        const activePageId = pageGraph?.pages[currentPage - 1]?.pageId;
                        setRasterTraceStatus('tracing');
                        setVectorRoiStatus('Auto-tracing: Detecting pipe run centerlines…');
                        const res = await portPdfPageVectorsToAnnotations(
                          page,
                          {
                            mode: portMode,
                            pageId: activePageId,
                            calibration: currentCalibration,
                            extract: {
                              ...(lastRasterRegionRect ? { regionRect: lastRasterRegionRect } : {}),
                              includeTextAnchors: portIncludeLabels || autoBranchTags,
                            },
                            import: { importTextLabels: portIncludeLabels },
                            attachBranchLabels: autoBranchTags,
                            autoTraceRaster: true,
                            rasterVectorize: {
                              method: rasterThresholdMethod,
                              rdpEpsilonPx: rasterRdpEpsilonPx,
                              minLengthPx: rasterMinLengthPx,
                            },
                          },
                        );
                        setRasterTraceStatus('done');
                        if (res.rasterTracePolylines > 0) {
                          addEngineeringObjects(owner,res.annotations.filter(a=>a.data.importedFromRasterTrace),'raster');
                          setVectorRoiStatus(
                            `Auto-traced ${res.rasterTracePolylines} pipe run(s) from ${lastRasterRegionRect ? 'cropped region' : 'scanned image'}.`,
                          );
                        } else {
                          setVectorRoiStatus(
                            'Auto-trace found no pipe runs. Try manual Trace or OCR.',
                          );
                        }
                      } catch (err) {
                        setRasterTraceStatus('error');
                        setVectorRoiStatus(
                          `Auto-trace failed: ${err instanceof Error ? err.message : String(err)}`,
                        );
                      } finally {
                        setPortBusy(false);
                      }
                    })();
                  }}
                  className="w-full flex items-center justify-center gap-1.5 text-[10px] py-1 bg-gradient-to-r from-cyan-600 to-blue-600 hover:from-cyan-700 hover:to-blue-700 text-white font-semibold"
                >
                  <Wand2 className="w-3 h-3" />
                  <span>
                    {rasterTraceStatus === 'rasterizing'
                      ? 'Rasterizing…'
                      : rasterTraceStatus === 'tracing'
                      ? 'Detecting lines…'
                      : lastRasterRegionRect
                      ? 'Auto-Trace Region'
                      : 'Auto-Trace Pipe Runs'}
                  </span>
                </Button>

                {/* Secondary fallbacks */}
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="secondary"
                    data-testid="raster-fallback-trace-btn"
                    onClick={activatePipeDrawing}
                    className="flex-1 flex items-center justify-center gap-1 text-[10px] py-0.5"
                  >
                    <Waypoints className="w-3 h-3" />
                    <span>Trace Polyline</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    data-testid="raster-fallback-ocr-btn"
                    onClick={() => {
                      cancelEngineeringTrace();
                      setActiveTool('select');
                      setCalloutActiveTool('ocr-region');
                    }}
                    className="flex-1 flex items-center justify-center gap-1 text-[10px] py-0.5"
                  >
                    <ScanText className="w-3 h-3" />
                    <span>OCR Region</span>
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>}

      {showTakeoff && <>
      {/* Grouped Items List */}
      <div className="space-y-1.5">
        <span className="block text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
          Aggregated Takeoff Items ({summary.groups.length})
        </span>

        {summary.groups.length > 0 && <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" disabled={!checkedKind || staleEngineering} onClick={showCheckedInCanvas}>
            Load checked to 3D Canvas
          </Button>
          <Button type="button" variant="secondary" onClick={() => checkMembers(filteredAnnotations.map(item => item.id), true)}>
            Check all in scope
          </Button>
          <Button type="button" variant="secondary" disabled={!checkedAnnotations.length}
            onClick={() => checkMembers(filteredAnnotations.map(item => item.id), false)}>
            Clear checks in scope
          </Button>
          <span role="status" className="text-xs">{checkedRows} of {summary.groups.length} rows checked</span>
        </div>}
        {checkedKinds.size > 1 && <p className="text-xs">Choose only pipe runs or only CAD shapes for the 3D handoff. You can export both together.</p>}
        {checkedAnnotations.length > checkedGeometry.length && <p className="text-xs">Non-geometry items are available in CSV and are not sent to Canvas.</p>}
        {summary.groups.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-400">
            {mode==='takeoff'?'No Canvas/MTO geometry found on this ':'No annotations found on this '}{scope === 'page' ? 'page' : 'document'}.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden bg-white dark:bg-slate-950">
            {summary.groups.map((group) => (
              <div key={group.key} className="p-2.5 text-xs flex items-center gap-2 hover:bg-slate-50 dark:hover:bg-slate-900 transition-colors">
                <input
                  type="checkbox"
                  aria-label={mode === "takeoff"
                    ? `Select ${group.label} (${group.type}, ${group.unit})`
                    : `Load ${group.label} (${group.type}, ${group.unit}) to 3D Canvas`}
                  title={group.annotationIds.some((id) => canvasKindById.get(id)) ? 'Include in checked export and Canvas handoff' : 'Include in checked CSV export'}
                  checked={group.annotationIds.every(id => checkedIds?.has(id))}
                  ref={node => {
                    if (node) node.indeterminate = group.annotationIds.some(id => checkedIds?.has(id)) && !group.annotationIds.every(id => checkedIds?.has(id));
                  }}
                  onChange={event => checkMembers(group.annotationIds, event.target.checked)}
                />
                <div className="min-w-0 flex-1 pr-2">
                  <div className="font-medium text-slate-800 dark:text-slate-200 truncate" title={group.label}>
                    {group.label}
                  </div>
                  <div className="text-[10px] text-slate-400 flex items-center gap-1.5 mt-0.5">
                    <span className="uppercase">{group.type}</span>
                    <span>•</span>
                    <span>P. {group.pages.join(', ')}</span>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <span className="inline-block px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 font-semibold text-[11px]">
                    Qty: {group.count}
                  </span>
                  {group.totalLengthReal > 0 && (
                    <div className="text-[10px] text-emerald-600 dark:text-emerald-400 mt-0.5">
                      {group.totalLengthReal.toFixed(1)} {group.unit}
                    </div>
                  )}
                  {group.totalAreaReal > 0 && (
                    <div className="text-[10px] text-purple-600 dark:text-purple-400 mt-0.5">
                      {group.totalAreaReal.toFixed(1)} {group.unit}²
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <button type="button" disabled={!checkedObjects.length || staleEngineering} onClick={previewGeometryPublish}
        className="rounded border px-2 py-1 text-xs disabled:opacity-40">Publish checked geometry…</button>

      {/* Standard Takeoff Actions */}
      <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2">
        <Button
          type="button"
          variant="secondary"
          onClick={() => handleExportCsv()}
          disabled={summary.groups.length === 0}
          className="flex items-center justify-center gap-1.5 text-xs py-1.5"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Export CSV</span>
        </Button>

        <Button type="button" variant="secondary" onClick={() => handleExportCsv(true)} disabled={!checkedAnnotations.length}
          className="flex items-center justify-center gap-1.5 text-xs py-1.5">
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          Export checked rows as CSV
        </Button>

        <Button
          type="button"
          variant="secondary"
          onClick={handleStampScheduleToSheet}
          disabled={summary.groups.length === 0}
          className="flex items-center justify-center gap-1.5 text-xs py-1.5"
          title="Preview a takeoff schedule before publishing it to the PDF"
        >
          <TableProperties className="w-3.5 h-3.5" />
          <span>Publish to PDF</span>
        </Button>
      </div>
      </>}

      {/* XML Builder & CAESAR II Interoperability Suite */}
      {showBranches && <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Code2 className="w-4 h-4 text-purple-600 dark:text-purple-400" />
            <span className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200">
              XML Builder & CAESAR II
            </span>
          </div>
          <span className="text-[10px] font-mono font-semibold text-purple-600 dark:text-purple-400">
            5-Table Model
          </span>
        </div>

        {/* Branch, Elevation & 3D Routing Mode inputs */}
        <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
          <div>
            <label htmlFor="piping-branch-input" className="block text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-0.5">
              Branch Name
            </label>
            <input
              id="piping-branch-input"
              aria-label="Branch Name"
              type="text"
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              className="w-full text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono"
            />
          </div>
          <div>
            <label htmlFor="piping-elevation-input" className="block text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-0.5">
              Elevation Z (mm)
            </label>
            <input
              id="piping-elevation-input"
              aria-label="Elevation Z (mm)"
              type="number"
              value={elevationZ}
              onChange={(e) => setElevationZ(Number(e.target.value))}
              className="w-full text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono"
            />
          </div>
          <div>
            <label htmlFor="piping-routing-mode-select" className="block text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-0.5">
              3D Routing
            </label>
            <select
              id="piping-routing-mode-select"
              aria-label="3D Routing Mode"
              value={routingMode}
              onChange={(e) => setRoutingMode(e.target.value as PipelineRoutingMode)}
              className="w-full text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1 font-mono font-medium"
            >
              <option value="plan">Plan (2D)</option>
              <option value="isometric">ISO (3D Riser)</option>
            </select>
          </div>
        </div>

        {/* CAD North-Up Coordinate Convention & Add Branch Trigger */}
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              data-testid="toggle-invert-y-axis"
              checked={invertYAxis}
              onChange={(e) => setInvertYAxis(e.target.checked)}
              className="rounded border-slate-300 text-purple-600 focus:ring-purple-500"
            />
            <span>CAD North-Up (+Y Up)</span>
          </label>
          <button
            type="button"
            data-testid="takeoff-add-branch-btn"
            onClick={openAddBranchDrawer}
            className="px-2 py-0.5 rounded font-medium bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800 hover:bg-purple-100"
          >
            + Add Branch
          </button>
        </div>

        {showAddBranchForm && (
          <div
            data-testid="takeoff-add-branch-form"
            className="p-2.5 rounded-md border border-purple-200 dark:border-purple-800 bg-purple-50/50 dark:bg-purple-950/20 space-y-2 text-xs"
          >
            <div className="flex items-center justify-between">
              <span className="font-bold text-purple-800 dark:text-purple-200">New Piping Branch</span>
              <button
                type="button"
                onClick={() => setShowAddBranchForm(false)}
                className="text-[10px] text-slate-500 hover:text-slate-800"
              >
                Close
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <div className="col-span-2">
                <label className="block text-[10px] font-semibold text-slate-500 uppercase">Branch Tag</label>
                <input
                  type="text"
                  aria-label="New Branch Tag"
                  value={newBranchTag}
                  onChange={(e) => setNewBranchTag(e.target.value)}
                  className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 uppercase">NPS Size</label>
                <select
                  aria-label="New Branch NPS Size"
                  value={newBranchBoreMm}
                  onChange={(e) => {
                    const bore = Number(e.target.value);
                    setNewBranchBoreMm(bore);
                    const spec = Object.values(STANDARD_ASME_PIPE_SPECS).find((s) => s.dnMm === bore);
                    if (spec) setNewBranchWallMm(spec.wallThicknessStdMm);
                  }}
                  className="w-full px-1.5 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                >
                  {Object.values(STANDARD_ASME_PIPE_SPECS).map((spec) => (
                    <option key={spec.nps} value={spec.dnMm}>
                      {spec.nps} ({spec.dnMm} mm)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 uppercase">Wall (mm)</label>
                <input
                  type="number"
                  step="0.01"
                  aria-label="New Branch Wall Thickness"
                  value={newBranchWallMm}
                  onChange={(e) => setNewBranchWallMm(Number(e.target.value))}
                  className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 uppercase">P1 (bar)</label>
                <input
                  type="number"
                  step="0.1"
                  aria-label="New Branch P1"
                  value={newBranchP1}
                  onChange={(e) => setNewBranchP1(Number(e.target.value))}
                  className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 uppercase">T1 (°C)</label>
                <input
                  type="number"
                  aria-label="New Branch T1"
                  value={newBranchT1}
                  onChange={(e) => setNewBranchT1(Number(e.target.value))}
                  className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-[10px] font-semibold text-slate-500 uppercase">Fluid Density (kg/m³)</label>
                <input
                  type="number"
                  step="10"
                  aria-label="New Branch Fluid Density"
                  value={newBranchFluidDensity}
                  onChange={(e) => setNewBranchFluidDensity(Number(e.target.value))}
                  className="w-full px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
              </div>
            </div>
            <div className="flex items-center gap-1.5 pt-1">
              <Button
                type="button"
                size="sm"
                variant="primary"
                data-testid="confirm-draw-new-branch-btn"
                onClick={handleDrawNewBranchRun}
                className="flex-1 text-[11px]"
              >
                Draw New Run
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid="assign-branch-selected-btn"
                disabled={selectedAnnotationIds.length === 0}
                onClick={handleAssignBranchToSelected}
                className="flex-1 text-[11px]"
              >
                Assign to Selected
              </Button>
            </div>
          </div>
        )}

        {/* Bidirectional 5-Table Round-Trip Grid */}
        <PipingTableGrid
          onApplyToSheet={handleApplyTableToSheet}
          onResetFromSheet={handleResetFromSheet}
          selectedNode={selectedNode}
          onSelectNode={setSelectedNode}
          onAddBranchClick={openAddBranchDrawer}
        />

        {/* 1-Click Action Buttons */}
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => handleCopyTableTsv(activeTableTab)}
            className="flex items-center justify-center gap-1 text-xs py-1.5"
            title="Copies the active table TSV for XML Builder"
          >
            {copiedKey === activeTableTab ? <Check className="w-3.5 h-3.5 text-green-600" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedKey === activeTableTab ? 'Copied TSV!' : `Copy ${activeTableTab.slice(0, 5)} TSV`}</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            onClick={handleDownloadCaesarXml}
            className="flex items-center justify-center gap-1 text-xs py-1.5 border border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/40"
            title="Compiles and downloads standard CAESAR II XML input file"
          >
            <FileCode className="w-3.5 h-3.5" />
            <span>Download CII XML</span>
          </Button>
        </div>

        {/* The local exports above remain available without a configured remote. */}
        {xmlBuilderBase && <Button
          type="button"
          variant="primary"
          onClick={handleLaunchXmlBuilder}
          className="w-full flex items-center justify-center gap-1.5 text-xs py-2 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white font-semibold shadow-xs"
          title="Opens XML Compare Utilities with all 5 tables pre-populated in XML Builder"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          <span>Open in XML Builder (Web App)</span>
        </Button>}
      </div>}

      {showCalibrationDialog && (
        <ScaleCalibrationDialog
          isOpen={showCalibrationDialog}
          currentPage={currentPage}
          totalDocumentPages={totalPages}
          currentCalibration={currentCalibration}
          calibrationOnly
          onClose={() => setShowCalibrationDialog(false)}
          onApplyWithMode={async (cal, applyScope) => {
            try {
              setEngineeringCalibration(captureDocumentMutationOwner(),currentPage,cal,applyScope);
              setEngineeringStatus('Scale changed in Canvas/MTO only.'); return true;
            } catch (error) { report(error); return false; }
          }}
        />
      )}
    </div>
  );
};
