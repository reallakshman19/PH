import { NativePageFillOverlay } from './NativePageFillOverlay';
import { selectedMarkupTextRects } from './textSelectionGeometry';
import React from 'react';
import { pdfEnggLabels, useEnggTools, type PdfEnggTool } from '@/components/shell/EnggTools';
import { TestTube, UploadCloud } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Virtualizer, type VirtualizerHandle } from 'virtua';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useMockPdf } from '@/hooks/useMockPdf';

import { PdfRendererAdapter, type PdfDocumentLease, type TextLayerItem } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { useNativeTextHitItems, pickNativeTextHit, primaryNativeHitItems } from './nativeTextSelection';
import type { ExistingTextSpan } from '@/core/existing-text/types';
import { useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import { selectionBounds } from '@/core/cad-geometry/cadSelectionNavigation';
import type { SceneRect } from '@/core/cad-geometry/sourceScene';
import { useSourceSceneStore, type SourceScenePreview } from '@/core/cad-modeling/sourceSceneStore';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent, isDocumentSessionOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { isNativeAnnotationLoadPending } from '@/core/annotations/nativeIntegrity';
import { useAnnotationStore } from '@/core/annotations/store';
import { annotationGroupBounds, boundGroupTranslation, initializeMarkupDraft, planAnnotationGroupResize, planAnnotationGroupResizeDetailed, remapAnnotationGeometry, translateCalloutLeaderData } from '@/core/annotations/geometryTransform';
import {supportsNativeFreeTextGroupScale} from '@/core/annotations/freeTextRigidGeometry';
import { cloudArcSvgPath } from '@/core/annotations/cloudArcGeometry';
import { newAnnotationToolData, supportsAnnotationRepeat, useAnnotationToolPreferences } from '@/core/annotations/toolPreferences';
import { DEFAULT_STAMP_SIZE } from '@/core/pdf-annotations/stampTextLayout';
import { computeRectFromPagePoints, getAnnotationPageVertices } from '@/core/annotations/pointsSpace';
import {
  deleteAnnotationVertex,
  insertAnnotationVertex,
  moveAnnotationVertex,
} from '@/core/annotations/vertexEditing';
import type { PdfAnnotation, Rect, AnnotationType, AnnotationData, Point2D, AnnotationNodeProps } from '@/core/annotations/types';
import { handleMatchPropertiesPick, handleMatchPropertiesTargets, matchPropertiesActive, useMatchProperties } from '@/core/annotations/matchPropertiesController';
import { normalizeCalloutTextRuns, type CalloutTextRun } from '@/core/annotations/calloutTextRuns';

import { isAnnotationType } from '@/core/annotations/annotationTypes';
import type { ActiveTool } from '@/core/editor/types';
import {
  isTextMarkTool as matrixIsTextMark,
  isDualModalityNoteTool as matrixIsDualModalityNote,
  isCanvasPlacementTool as matrixIsCanvasPlacement,
  isFreehandInkTool as matrixIsInk,
} from '@/core/tools/toolInteractionMatrix';
import { TextSelectionActionBubble } from './TextSelectionActionBubble';
import { useEditorStore } from '@/core/editor/store';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { usePdfStore, type PdfRenderBasis } from '@/core/session/pdfStore';
import { beginDocumentOpenIntent, isDocumentOpenIntentCurrent } from '@/core/session/documentOpenIntent';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import {
  resolveActivePdfRendererInput,
} from '@/core/session/activePdfRendererInput';
import { useReviewStore } from '@/core/review/store';
import { annotationRegistry } from '../../core/annotations/registry';
import {
  computeDefaultCalloutKnee, findNearestEdge, primaryCalloutLeader, resolveCalloutLeaderKnee, snapKneeToOrtho,
} from '@/core/annotations/callout-geometry';
import { useAnnotationPersistence } from './useAnnotationPersistence';
import { useWriterPersistence } from './useWriterPersistence';
import { useShallow } from 'zustand/react/shallow';

import { usePageRenderer } from '@/core/renderer/usePageRenderer';
import { useIsRapidScrolling } from '@/core/renderer/scrollVelocityStore';
import { PageThumbnailPlaceholder } from './PageThumbnailPlaceholder';
import { isNativeAppearancePreviewCandidate, useNativeAppearancePreviews } from '@/core/renderer/useNativeStampAppearances';
import { NativeAppearanceNode } from '@/components/annotations/NativeAppearanceNode';

import { useSearchStore, type SearchNavigationRequest } from '@/core/search/store';
import { FileAdapter, type PickedPdfFileSource } from '@/adapters/file/FileAdapter';
import { admitAndOpenPdfFile, firstAdmissionErrorMessage } from '@/core/admission/openPdf';
import { openWithPasswordRetry } from '@/core/pdf/passwordPromptBridge';
import {
  admitDonorPdfFiles,
  assertAdmittedDonorSetDispatchAllowed,
  firstDonorAdmissionErrorMessage,
  type AdmittedDonorPdf,
} from '@/core/admission/donorPdf';
import { isOperationCancelledError } from '@/core/cancellation/operationCancellation';
import { openBlankDocumentDialog } from '@/core/document/blankDocumentTypes';
import { InlineExistingTextEditor } from './InlineExistingTextEditor';
import { ExistingTextFrameOverlay } from './ExistingTextFrameOverlay';
import { commandBus } from '@/core/commands/bus';
import { materializePdfCommand } from '@/core/commands/types';
import { useToastStore } from '@/core/toast/store';
import { InsertPdfDialog } from '@/components/dialogs/InsertPdfDialog';
import { Modal } from '@/components/ui/Modal';
import { CalloutOverlay } from '@/components/callout/CalloutOverlay';
import { WriterOverlayLayer } from '@/components/writer-v2/WriterOverlayLayer';
import { useCalloutStore } from '@/core/callout/store';
import { ocrStore } from '@/core/ocr/store';
import { useOcrStore as useOcrReviewStore } from '@/core/ocr/ocrStore';
import { pdfRectToViewportSelection, viewportSelectionToPdfRect } from '@/core/ocr/ocrViewportGeometry';
import { addRegion as addRedactionRegion, updateRegionByAnnotationId } from '@/core/redaction/store';
import { OcrCanvasTextLayer } from '@/components/ocr/canvas/OcrCanvasTextLayer';
import { InlineOcrCorrectionPopover } from '@/components/ocr/canvas/InlineOcrCorrectionPopover';
import type { OcrReviewFocus, OcrWord } from '@/core/ocr/types';
import EquationOverlay from '@/components/viewer/EquationOverlay';
import { AcroFormOverlay } from '@/components/viewer/AcroFormOverlay';
import { useAcroFormStore } from '@/core/pdf-forms/store';
import { SearchHighlightOverlay } from '@/components/viewer/SearchHighlightOverlay';
import { error as logError } from '@/core/logger/service';
import { SnapIndicatorOverlay } from '../annotations/SnapIndicatorOverlay';
import {
  collectPageSnapPoints,
  resolveLineEndpoint,
  type SnapResult,
} from '@/core/annotations/cadSnapping';
import { DrawingScaleBar } from '../annotations/DrawingScaleBar';
import { ScaleCalibrationDialog } from '../dialogs/ScaleCalibrationDialog';
import { GuidedEnggDock } from './GuidedEnggDock';
import { CadGridOverlay } from '../cad/CadGridOverlay';
import { CursorPolarTrackingHud } from '../cad/CursorPolarTrackingHud';
import { CadDraftingToolbar } from '../cad/CadDraftingToolbar';
import { ContinuousModelingHud } from '../cad/ContinuousModelingHud';
import { INITIAL_TELEMETRY, useCadModelingStore } from '@/core/cad-modeling/store';
import { usePipingTableStore } from '@/core/pipeline-geometry/table-store/pipingTableStore';
import {
  buildBranchAnnotationData,
  deriveNextBranchTag,
  deriveNextStartNodeNumber,
} from '@/core/pipeline-geometry/branchHelpers';
import {
  applyPageScaleCalibration,
  detectDefaultRescaleGeometry,
} from '@/core/annotations/scaleController';
import { resolvePageDisplayCalibration } from '@/core/annotations/calibration';
import { snapToIsometricGrid, snapToOrthogonalGrid } from '@/core/cad-grid/gridMath';
import type { CadGridMode, IsoplaneMode } from '@/core/cad-grid/types';
import type { ScaleCalibration } from '@/core/annotations/types';
import { useWorkspaceViewport } from './useWorkspaceViewport';
import { canRetainWorkspaceHost, sameWorkspacePageLayout, workspacePageSize } from './workspaceRevisionLayout';
import type { PageGraph, PageNode } from '@/core/pages/types';
import { EngineeringTakeoffPane, EngineeringWorkspacePane } from './EngineeringWorkspacePane';
import { EngineeringSplit } from './EngineeringSplit';
import { GuidedCanvasReview, GuidedCanvasResult, GuidedCropOverlay, type GuidedCrop, type GuidedCanvasOutput } from './GuidedPdfCanvas';
import { GuidedPdfRegionWork } from './GuidedPdfRegionWork';
import { cancelEngineeringTrace, finishEngineeringTrace, useEngineeringStore } from '@/core/engineering-workspace/store';
import { closeTakeoffWorkspace, openTakeoffGeometrySources, openTakeoffWorkspace, useTakeoffPresentation } from '@/core/cad-modeling/takeoffPresentation';

type TransformState =
  | {
      ids: string[];
      targetId: string;
      mode: 'move' | 'resize' | 'move-all';
      startClientX: number;
      startClientY: number;
      startRects: Record<string, Rect>;
      startAnchors: Record<string, Point2D | null>;
      startKnees: Record<string, Point2D | null>;
      startPoints: Record<string, number[] | null>;
      pageWidth: number;
      pageHeight: number;
    }
  | null;

type AnchorDragState =
  | {
      id: string;
      startClientX: number;
      startClientY: number;
      startAnchor: Point2D;
      pageWidth: number;
      pageHeight: number;
    }
  | null;

type TextSelectionDraft = {
  text: string;
  rects: Rect[];
  unionRect: Rect;
};

type AnnotationRendererProps = AnnotationNodeProps<AnnotationType> & {
  anchorPoint?: Point2D | null;
  kneePoint?: Point2D | null;
  onAnchorDragStart?: (event: React.PointerEvent<SVGCircleElement>) => void;
  onKneeDragStart?: (event: React.PointerEvent<SVGElement>, knee: Point2D) => void;
};

type CadSourceLocation = {
  requestId: symbol;
  owner: DocumentMutationOwner;
  pageNumber: number;
  pageId: string;
  bounds: SceneRect;
};

export const DocumentWorkspace: React.FC = () => {
  const {
    annotations,
    setAnnotations,
    addAnnotation,
    addManyAnnotations,
    updateAnnotation,
    updateManyAnnotations,
    setActiveAnnotationId,
    selectedAnnotationIds,
    setSelection,
    toggleSelection,
    clearSelection,
    pageCalibrations,
    getPageCalibration,
  } = useAnnotationStore(useShallow((state) => ({
    annotations: state.annotations,
    setAnnotations: state.setAnnotations,
    addAnnotation: state.addAnnotation,
    addManyAnnotations: state.addManyAnnotations,
    updateAnnotation: state.updateAnnotation,
    updateManyAnnotations: state.updateManyAnnotations,
    setActiveAnnotationId: state.setActiveAnnotationId,
    selectedAnnotationIds: state.selectedAnnotationIds,
    setSelection: state.setSelection,
    toggleSelection: state.toggleSelection,
    clearSelection: state.clearSelection,
    pageCalibrations: state.pageCalibrations,
    getPageCalibration: state.getPageCalibration,
  })));
  const nativeIntegrity = useAnnotationStore((state) => state.nativeIntegrity);
  const isMobile = useIsMobile();

  const {
    workingBytes,
    documentKey,
    revisionStoreId,
    originalRevisionId,
    activeRevisionId,
    pageGraph,
    viewState,
    setPage,
    setZoom,
  } = useSessionStore(useShallow((state) => ({
    workingBytes: state.workingBytes,
    documentKey: state.documentKey,
    revisionStoreId: state.revisionStoreId,
    originalRevisionId: state.originalRevisionId,
    activeRevisionId: state.activeRevisionId,
    pageGraph: state.pageGraph,
    viewState: state.viewState,
    setPage: state.setPage,
    setZoom: state.setZoom,
  })));

  const {
    activeTool,
    annotationPlacementVersion,
    existingTextSelection,
    setExistingTextSelection,
    setInspectorTab,
    setRightPanelVisible,
    setMobileSheetOpen,
    cadGridMode: storedCadGridMode,
    cadIsoplane: storedCadIsoplane,
    cadGridSnap: storedCadGridSnap,
    cadGridSpacing,
  } = useEditorStore(useShallow((state) => ({
    activeTool: state.activeTool,
    annotationPlacementVersion: state.annotationPlacementVersion,
    existingTextSelection:
      state.existingTextSelection,
    setExistingTextSelection:
      state.setExistingTextSelection,
    setInspectorTab:
      state.setInspectorTab,
    setRightPanelVisible:
      state.setRightPanelVisible,
    setMobileSheetOpen:
      state.setMobileSheetOpen,
    cadGridMode:
      state.cadGridMode ?? 'none',
    cadIsoplane:
      state.cadIsoplane ?? 'all',
    cadGridSnap:
      state.cadGridSnap ?? false,
    cadGridSpacing:
      state.cadGridSpacing ?? 20,
  })));



  const { hideResolved } = useReviewStore(useShallow((state) => ({
    hideResolved: state.hideResolved,
  })));
  const searchNavigation = useSearchStore((state) => state.navigationRequest);

  const sortedVisibleAnnotations = React.useMemo(
    () =>
      annotations
        .filter((annotation) => !hideResolved || annotation.data?.review?.status !== 'resolved')
        .slice()
        .sort((a, b) => {
          if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
          return readZIndex(a) - readZIndex(b);
        }),
    [annotations, hideResolved],
  );

  const pageAnnotationsMap = React.useMemo(() => {
    const byPage = new Map<number, PdfAnnotation[]>();
    for (const annotation of sortedVisibleAnnotations) {
      const existing = byPage.get(annotation.pageNumber);
      if (existing) {
        existing.push(annotation);
      } else {
        byPage.set(annotation.pageNumber, [annotation]);
      }
    }
    return byPage;
  }, [sortedVisibleAnnotations]);

  const emptyPageAnnotations = React.useMemo<PdfAnnotation[]>(() => [], []);

  const ocrReviewFocus = useOcrReviewStore((state) => state.reviewFocus);
  const setSharedPdfDoc = usePdfStore((state) => state.setPdfDoc);
  const {
    acroFormFieldCount,
    acroFormDirtyCount,
    acroFormHighlightFields,
    toggleAcroFormHighlight,
    resetAcroFormValues,
  } = useAcroFormStore(
    useShallow((state) => ({
      acroFormFieldCount: state.fields.length,
      acroFormDirtyCount: state.dirtyFieldNames.length,
      acroFormHighlightFields: state.highlightFields,
      toggleAcroFormHighlight: state.toggleHighlightFields,
      resetAcroFormValues: state.resetFormValues,
    })),
  );

  const sessionGeneration = useSessionStore(getDocumentSessionGeneration);
  const is3DOpen = useCanvasPresentation((state) => state.visible && state.generation === sessionGeneration);
  const cadSheetActive = useCanvasPresentation((state) =>
    state.visible && state.generation === sessionGeneration && state.draftingOnSheet);
  const cadGridMode = cadSheetActive ? storedCadGridMode : 'none';
  const cadGridSnap = cadSheetActive && storedCadGridSnap;
  const cadIsoplane = cadSheetActive ? storedCadIsoplane : 'all';
  const drafting = useCadModelingStore(state => state.drafting);
  const cadOrtho = cadSheetActive && drafting.orthoEnabled;
  const cadPolarStep = cadSheetActive && drafting.polarTrackingEnabled ? drafting.polarAngleStepDeg : undefined;
  const toggleSheetGrid = () => useEditorStore.getState().setCadGridMode(cadGridMode === 'none' ? 'ortho' : 'none');
  const toggleSheetGridSnap = () => useEditorStore.getState().toggleCadGridSnap();
  const engg = useEnggTools();
  const setPdfTools = engg?.setPdfTools;
  const focusPdfTool = engg?.focusTool;
  const takeoffOpen = useTakeoffPresentation(state => state.generation === sessionGeneration);
  const traceOwner = useEngineeringStore(state => state.traceOwner);
  const tracingEngineering = traceOwner?.generation === sessionGeneration && activeTool==='perimeter-takeoff';
  // MTO tracing retains its built-in object snap, independent of CAD preferences.
  const cadObjectSnap = (cadSheetActive && drafting.objectSnapEnabled) || tracingEngineering;
  React.useEffect(() => {
    if (traceOwner && (traceOwner.generation !== sessionGeneration || activeTool !== 'perimeter-takeoff')) cancelEngineeringTrace();
  }, [traceOwner, sessionGeneration, activeTool]);
  const takeoffRequest = useTakeoffPresentation(state => state.request);
  const sourceRegionMode = useTakeoffPresentation(state =>
    state.generation===sessionGeneration ? state.sourceRegionMode : null);
  const sourceRegionRequest = sourceRegionMode ? takeoffRequest : null;
  const [canvasVisitedGeneration,setCanvasVisitedGeneration]=React.useState<number|null>(null);
  const [sourceOcrGeneration,setSourceOcrGeneration]=React.useState<number|null>(null);
  const [narrowPdfAt, setNarrowPdfAt] = React.useState<{ request: number; canvas: boolean } | null>(null);
  const showPdfOnNarrow = narrowPdfAt?.request === takeoffRequest && narrowPdfAt.canvas === is3DOpen;
  const [loadedPdf, setLoadedPdf] = React.useState<(PdfRenderBasis & { doc: PDFDocumentProxy; layout: PageGraph<PageNode> | null }) | null>(null);
  const pdfDoc = loadedPdf?.documentKey === documentKey && loadedPdf.workingBytes === workingBytes
    && loadedPdf.sessionGeneration === sessionGeneration ? loadedPdf.doc : null;
  // The previous renderer is never offered for editing a newer revision.
  // Its canonical layout alone can keep the virtual scroll host mounted.
  const keepRevisionLayout = React.useMemo(() => loadedPdf?.sessionGeneration === sessionGeneration
    && sameWorkspacePageLayout(loadedPdf.layout, pageGraph), [loadedPdf, sessionGeneration, pageGraph]);
  const keepRevisionHost = React.useMemo(() => canRetainWorkspaceHost(loadedPdf?.layout, pageGraph,
    loadedPdf?.sessionGeneration, sessionGeneration), [loadedPdf, pageGraph, sessionGeneration]);
  const displayPageCount = pdfDoc?.numPages ?? (keepRevisionHost ? pageGraph?.pages.length ?? 0 : 0);
  const [guided, setGuided] = React.useState<{
    tool: PdfEnggTool; owner: DocumentMutationOwner; pdf: PDFDocumentProxy; crop?: GuidedCrop; output?: GuidedCanvasOutput;
  }>();
  const guidedState = guided && pdfDoc === guided.pdf && isDocumentMutationOwnerCurrent(guided.owner) ? guided : undefined;
  const cropInstruction = React.useRef<HTMLHeadingElement>(null);
  // Drop transient intent immediately on a file or revision change; unmount aborts pending work.
  if (guided && !guidedState) setGuided(undefined);
  const guidedTool=guidedState?.tool;
  const [guidedPanelCollapsed, setGuidedPanelCollapsed] = React.useState(false);
  const showGuidedDock = Boolean(guidedState?.crop && !guidedState.output);
  const cancelGuided = React.useCallback(() => {
    setGuided(undefined);
    setNarrowPdfAt({request:takeoffRequest,canvas:is3DOpen});
    if (guidedTool && focusPdfTool) {
      useEditorStore.getState().setActiveMode('engg');
      requestAnimationFrame(() => focusPdfTool(guidedTool));
    }
  }, [focusPdfTool,guidedTool,is3DOpen,takeoffRequest]);
  const handOffGuided=React.useCallback(()=>{
    setGuided(undefined);
    setNarrowPdfAt(null);
  },[]);
  const redrawGuided=React.useCallback(()=>{
    setGuidedPanelCollapsed(false);
    setGuided(previous=>previous&&isDocumentMutationOwnerCurrent(previous.owner)
      ? {...previous,crop:undefined,output:undefined}:previous);
  },[]);
  const acceptGuidedCrop = React.useCallback((crop: GuidedCrop) => {
    setGuided(previous => previous && !previous.output && isDocumentMutationOwnerCurrent(previous.owner)
      ? { ...previous, crop } : previous);
  }, []);
  const drawingGuided = Boolean(guidedState && !guidedState.crop);
  const workingGuided=guidedState?.crop&&guidedState.tool!=='canvas'?guidedState:undefined;
  React.useLayoutEffect(() => {
    if (!setPdfTools || !pdfDoc) return;
    setPdfTools({
      busy: Boolean(guidedTool),
      openWorkspace(tool) {
        setSourceOcrGeneration(null);
        setNarrowPdfAt(null);
        if(tool==='takeoff') {openTakeoffWorkspace();return;}
        closeTakeoffWorkspace();
        useCanvasPresentation.getState().open();
      },
      run: (tool) => {
        if (!guidedTool) {
          setSourceOcrGeneration(null);
          closeTakeoffWorkspace();
          useCanvasPresentation.getState().close();
          setNarrowPdfAt(null);
          setGuidedPanelCollapsed(false);
          setGuided({tool,pdf:pdfDoc,owner:captureDocumentMutationOwner()});
        }
      },
    });
    return () => setPdfTools(null);
  }, [pdfDoc,guidedTool,setPdfTools]);
  React.useEffect(() => {
    if (drawingGuided) cropInstruction.current?.focus({ preventScroll: true });
  }, [drawingGuided]);
  const [loading, setLoading] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const browseInFlight = React.useRef(false);
  const [openingFile, setOpeningFile] = React.useState(false);
  const [openingSample, setOpeningSample] = React.useState<'practice' | 'benchmark' | null>(null);
  const sampleLoading = openingSample !== null;
  const [sampleGeneration,setSampleGeneration]=React.useState<number|null>(null);
  const sampleOpen=React.useRef<AbortController|null>(null);
  React.useEffect(()=>()=>sampleOpen.current?.abort(),[]);

  const [restoredCount, setRestoredCount] = React.useState(0);
  const [annotationRecovery, setAnnotationRecovery] = React.useState<{
    count: number;
    settle: (restore: boolean) => void;
  } | null>(null);
  const confirmAnnotationRecovery = React.useCallback((count: number, signal: AbortSignal) => {
    return new Promise<boolean>((resolve) => {
      if (signal.aborted) { resolve(false); return; }
      const settle = (restore: boolean) => {
        signal.removeEventListener('abort', abort);
        setAnnotationRecovery(current => current?.settle === settle ? null : current);
        resolve(restore && !signal.aborted);
      };
      const abort = () => settle(false);
      signal.addEventListener('abort', abort, { once: true });
      setAnnotationRecovery({ count, settle });
    });
  }, []);
  const declineAnnotationRecovery = React.useCallback(() => annotationRecovery?.settle(false), [annotationRecovery]);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const vlistRef = React.useRef<VirtualizerHandle>(null);
  const pdfScrollRef = React.useRef<HTMLDivElement>(null);
  const [isPanning, setIsPanning] = React.useState(false);
  const lastPanPos = React.useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const viewport = useWorkspaceViewport({
    containerRef,
    listRef: vlistRef,
    pdf: !loading ? pdfDoc : null,
    keepRevisionLayout,
    documentKey,
    generation: sessionGeneration,
    pageGraph,
    viewState,
  });
  const markProgrammaticScroll = viewport.onProgrammaticScroll;
  // PageGraph already contains every page's native size. Use the widest
  // rotated page, not just page 1, to keep the virtual scroll range stable.
  const widestPage = React.useMemo(() => pageGraph?.pages.reduce((width, page) => (
    Math.max(width, page.rotation === 90 || page.rotation === 270 ? page.height : page.width)
  ), 0) ?? 0, [pageGraph]);

  const [drawingLineStart, setDrawingLineStart] = React.useState<{
    pageNumber: number;
    x: number;
    y: number;
  } | null>(null);
  const [drawingPolyline, setDrawingPolyline] = React.useState<{
    pageNumber: number;
    vertices: Point2D[];
  } | null>(null);
  const [drawingLineCurrent, setDrawingLineCurrent] = React.useState<{
    x: number;
    y: number;
  } | null>(null);
  const [activeSnapResult, setActiveSnapResult] = React.useState<SnapResult | null>(null);
  const [isAngleConstrained, setIsAngleConstrained] = React.useState(false);
  const [showScaleDialog, setShowScaleDialog] = React.useState(false);
  const cadSheetHeading = React.useRef<HTMLHeadingElement>(null);
  React.useLayoutEffect(() => {
    if (!cadSheetActive) return;
    const prior = useEditorStore.getState().activeTool;
    useEditorStore.getState().setActiveTool('select');
    useCadModelingStore.setState({ telemetry: { ...INITIAL_TELEMETRY } });
    cadSheetHeading.current?.focus({ preventScroll: true });
    return () => {
      useCadModelingStore.setState({ telemetry: { ...INITIAL_TELEMETRY } });
      if (sessionGeneration === getDocumentSessionGeneration()) useEditorStore.getState().setActiveTool(prior);
    };
  }, [cadSheetActive, sessionGeneration]);

  const [cadLocation, setCadLocation] = React.useState<CadSourceLocation | null>(null);
  const revealedCadLocation = React.useRef<symbol | null>(null);
  React.useEffect(() => {
    if (!cadLocation) return;
    const timer = window.setTimeout(() => setCadLocation(null), 8000);
    return () => window.clearTimeout(timer);
  }, [cadLocation]);

  const revealCadLocation = React.useCallback((target: CadSourceLocation, marker: HTMLElement) => {
    const { owner, pageNumber } = target;
    const state = useSessionStore.getState();
    if (revealedCadLocation.current === target.requestId || !isDocumentMutationOwnerCurrent(owner)
      || useCanvasPresentation.getState().visible
      || state.viewState.currentPage !== pageNumber
      || state.pageGraph?.pages[pageNumber - 1]?.pageId !== target.pageId) return;
    const scroller = pdfScrollRef.current;
    if (!scroller || !scroller.contains(marker)) return;
    const a = scroller.getBoundingClientRect(), b = marker.getBoundingClientRect();
    revealedCadLocation.current = target.requestId;
    markProgrammaticScroll();
    scroller.scrollTo({
      left: scroller.scrollLeft + b.left + b.width / 2 - a.left - scroller.clientWidth / 2,
      top: scroller.scrollTop + b.top + b.height / 2 - a.top - scroller.clientHeight / 2,
      behavior: 'instant',
    });
  }, [markProgrammaticScroll]);

  const addToast = useToastStore((state) => state.addToast);
  const [stagedInsert, setStagedInsert] = React.useState<{
    donor: AdmittedDonorPdf;
    controller: AbortController;
    documentKey: string;
  } | null>(null);
  const [isDraggingExternal, setIsDraggingExternal] = React.useState(false);
  const dragCounterRef = React.useRef(0);
  const donorOperationRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => {
    donorOperationRef.current?.abort('document workspace unmounted');
  }, []);

  const executeInsertPdf = async (
    staged: {
      donor: AdmittedDonorPdf;
      controller: AbortController;
      documentKey: string;
    },
    config: {
      donorPageIndices?: number[];
      placement: 'before' | 'after';
      targetPage: number;
    },
  ) => {
    const atIndex = config.placement === 'before'
      ? config.targetPage - 1
      : config.targetPage;
    const count = config.donorPageIndices?.length ?? staged.donor.pageCount;

    try {
      const result = await commandBus.execute({
        command: materializePdfCommand(
          {
            type: 'INSERT_PAGES',
            payload: {
              atIndex,
              donorResourceId: 'donor:0',
              donorPageIndices: config.donorPageIndices,
            },
          },
          'document-workspace',
          useSessionStore.getState().documentKey ?? staged.documentKey,
        ),
        signal: staged.controller.signal,
        resources: {
          donors: {
            'donor:0': staged.donor,
          },
        },
      });

      if (!result.success) {
        throw new Error(result.error?.message ?? 'Failed to insert pages.');
      }

      addToast({
        type: 'success',
        title: 'PDF Inserted',
        message: `Inserted ${count} page(s) from ${staged.donor.fileName}.`,
      });
    } catch (error) {
      if (!isOperationCancelledError(error) && !staged.controller.signal.aborted) {
        addToast({
          type: 'error',
          title: 'Insert Failed',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      if (donorOperationRef.current === staged.controller) {
        donorOperationRef.current = null;
      }
      setStagedInsert(null);
    }
  };

  const handleExternalFileDrop = async (files: FileList | File[]) => {
    if (!workingBytes) return;

    const fileList = Array.from(files);
    const pdfFiles = fileList.filter(
      (file) => file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf',
    );

    if (pdfFiles.length === 0) {
      addToast({
        type: 'error',
        title: 'Unsupported File',
        message: 'Please drop a valid PDF file (.pdf).',
      });
      return;
    }

    const owner = captureDocumentMutationOwner();
    const expectedDocumentKey = owner.session.documentKey;
    if (!expectedDocumentKey || expectedDocumentKey !== documentKey) return;
    const isContextCurrent = () => isDocumentMutationOwnerCurrent(owner);
    const controller = new AbortController();
    donorOperationRef.current?.abort('superseded by newer drag-drop donor operation');
    donorOperationRef.current = controller;

    const sources: PickedPdfFileSource[] = pdfFiles.map((file) => ({ file }));

    let staged = false;
    try {
      const result = await admitDonorPdfFiles(
        sources,
        'DOCUMENT_VIEWPORT',
        sources.length > 1 ? 'MERGE_PDF' : 'INSERT_PAGES',
        {
          signal: controller.signal,
          ownerDocumentKey: expectedDocumentKey,
          isContextCurrent,
        },
      );

      if (controller.signal.aborted) return;

      if (result.outcome !== 'ACCEPTED') {
        addToast({
          type: 'error',
          title: 'Insert PDF Failed',
          message: firstDonorAdmissionErrorMessage(result) ?? 'The dropped PDF could not be admitted.',
        });
        return;
      }

      if (result.value.donors.length === 0) return;

      if (result.value.donors.length === 1) {
        const donor = result.value.donors[0]!;
        staged = true;
        setStagedInsert({
          donor,
          controller,
          documentKey: expectedDocumentKey,
        });
      } else {
        assertAdmittedDonorSetDispatchAllowed(result.value, {
          ownerDocumentKey: expectedDocumentKey,
          isContextCurrent,
          signal: controller.signal,
        });
        const donors = result.value.donors;
        const donorResourceIds = donors.map((_, index) => `donor:${index}`);
        const insertResult = await commandBus.execute({
          command: materializePdfCommand(
            {
              type: 'MERGE_PDF',
              payload: { atIndex: owner.session.viewState.currentPage, donorResourceIds },
            },
            'document-workspace',
            expectedDocumentKey,
          ),
          signal: controller.signal,
          resources: {
            donors: Object.fromEntries(donors.map((donor, index) => [donorResourceIds[index], donor])),
          },
        });
        if (!insertResult.success) {
          throw new Error(insertResult.error?.message ?? 'Failed to insert dropped PDF pages.');
        }
        const totalPagesInserted = donors.reduce((total, donor) => total + donor.pageCount, 0);
        addToast({
          type: 'success',
          title: 'Batch PDFs Inserted',
          message: `Inserted ${totalPagesInserted} pages from ${donors.length} PDF files.`,
        });
      }
    } catch (err) {
      if (isOperationCancelledError(err)) return;
      addToast({
        type: 'error',
        title: 'Insert PDF Failed',
        message: err instanceof Error ? err.message : 'Failed to admit dropped PDF.',
      });
    } finally {
      if (!staged && donorOperationRef.current === controller) donorOperationRef.current = null;
    }
  };

  const handleInsertPdfShortcut = React.useCallback(async () => {
    if (!workingBytes) return;
    const expectedDocumentKey = documentKey ?? 'default';
    const controller = new AbortController();
    donorOperationRef.current?.abort('superseded by newer donor operation');
    donorOperationRef.current = controller;

    try {
      const sources = await FileAdapter.pickPdfFileSources(false);
      if (sources.length === 0) return;
      const result = await admitDonorPdfFiles(
        sources,
        'DOCUMENT_VIEWPORT',
        'INSERT_PAGES',
        {
          signal: controller.signal,
          ownerDocumentKey: expectedDocumentKey,
        },
      );
      if (controller.signal.aborted) return;
      if (result.outcome !== 'ACCEPTED') {
        if (result.outcome !== 'CANCELLED') {
          addToast({
            type: 'error',
            title: 'Donor PDF Rejected',
            message: firstDonorAdmissionErrorMessage(result) ?? 'The donor PDF could not be admitted.',
          });
        }
        return;
      }
      if (result.value.donors.length === 0) return;
      const donor = result.value.donors[0]!;
      setStagedInsert({
        donor,
        controller,
        documentKey: expectedDocumentKey,
      });
    } catch (err) {
      if (isOperationCancelledError(err)) return;
      addToast({
        type: 'error',
        title: 'Admission Error',
        message: err instanceof Error ? err.message : 'Failed to admit donor PDF.',
      });
    }
  }, [workingBytes, documentKey, addToast]);

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTyping =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable;
      if (isTyping) return;

      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'i') {
        event.preventDefault();
        void handleInsertPdfShortcut();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleInsertPdfShortcut]);

  const { openMockPdf, loading: mockLoading } = useMockPdf();

  const openRegionSample=async()=>{
    if(browseInFlight.current||sampleOpen.current||mockLoading)return;
    const owner=captureDocumentMutationOwner();
    if(owner.session.workingBytes||owner.session.activeRevisionId)return;
    const writerBefore=useWriterV2Store.getState();
    const openIntent=beginDocumentOpenIntent();
    const controller=new AbortController();
    sampleOpen.current=controller;
    setOpeningSample('practice');setLoadError(null);
    try {
      const {openSourceRegionSample}=await import('@/core/engineering-workspace/openSourceRegionSample');
      await openSourceRegionSample({owner,writerBefore,openIntent,signal:controller.signal});
      if(!controller.signal.aborted && isDocumentOpenIntentCurrent(openIntent)){
        setSampleGeneration(getDocumentSessionGeneration());
        setNarrowPdfAt(null);
        useCanvasPresentation.getState().open();
      }
    } catch(error) {
      if(!controller.signal.aborted&&isDocumentOpenIntentCurrent(openIntent)&&isDocumentMutationOwnerCurrent(owner)){
        setLoadError(error instanceof Error?error.message:'Could not open the practice project.');
      }
    } finally {
      if(sampleOpen.current===controller){
        sampleOpen.current=null;
        if(!controller.signal.aborted)setOpeningSample(null);
      }
    }
  };


  const openBenchmarkPdf = async () => {
    if (browseInFlight.current || sampleOpen.current || mockLoading) return;
    const owner = captureDocumentMutationOwner();
    if (owner.session.workingBytes || owner.session.activeRevisionId) return;
    const intent = beginDocumentOpenIntent();
    const controller = new AbortController();
    const { signal } = controller;
    const current = () => !signal.aborted && isDocumentOpenIntentCurrent(intent)
      && isDocumentMutationOwnerCurrent(owner);
    sampleOpen.current = controller;
    setOpeningSample('benchmark');
    setLoadError(null);
    try {
      const { loadBenchmarkPdfFile } = await import('@/adapters/file/loadBenchmarkPdfFile');
      if (!current()) return;
      const file = await loadBenchmarkPdfFile(signal);
      if (!current()) return;
      const result = await admitAndOpenPdfFile(file, 'WORKSPACE_PICKER', { signal, openIntent: intent });
      if (current() && result.outcome !== 'ACCEPTED' && result.outcome !== 'CANCELLED') {
        setLoadError(firstAdmissionErrorMessage(result) ?? 'The benchmark PDF could not be opened. Try again.');
      }
    } catch (error) {
      if (current()) {
        setLoadError(error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : 'Could not download the benchmark PDF. Check your connection and try again.');
      }
    } finally {
      if (sampleOpen.current === controller) {
        sampleOpen.current = null;
        if (!signal.aborted) setOpeningSample(null);
      }
    }
  };

  const handleBrowse = async () => {
    if (browseInFlight.current || sampleOpen.current) return;
    browseInFlight.current = true;
    setLoadError(null);
    try {
      const [picked] = await FileAdapter.pickPdfFileSources(false);
      if (!picked) return;
      setOpeningFile(true);

      const { result, cancelledByPasswordPrompt } = await openWithPasswordRetry(
        (password) => admitAndOpenPdfFile(picked.file, 'WORKSPACE_PICKER', {
          recoverEditableWriter: true,
          saveHandle: picked.handle ?? null,
          ...(password !== undefined ? { password } : {}),
        }),
        picked.file.name,
      );
      if (result.outcome !== 'ACCEPTED' && !cancelledByPasswordPrompt) {
        setLoadError(firstAdmissionErrorMessage(result) ?? 'PDF opening was cancelled.');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setLoadError(String(err));
    } finally {
      browseInFlight.current = false;
      setOpeningFile(false);
    }
  };

  React.useEffect(() => {
    let cancelled = false;
    let lease: PdfDocumentLease | null = null;
    const controller = new AbortController();

    const releaseLease = async () => {
      if (!lease) return;
      const currentLease = lease;
      lease = null;
      await currentLease.release();
    };

    const load = async () => {
      const hasActiveDocument = Boolean(
        workingBytes || activeRevisionId,
      );
      if (!hasActiveDocument) {
        setLoadedPdf(null);
        setSharedPdfDoc(null);
        setLoadError(null);
        useAcroFormStore.getState().clearForm();
        return;
      }

      if (workingBytes) {
        void useAcroFormStore.getState().hydrateFromBytes(
          documentKey ?? 'active-doc',
          workingBytes,
        );
      } else {
        useAcroFormStore.getState().clearForm();
      }

      setLoading(true);
      setLoadError(null);

      try {
        const rendererInput =
          await resolveActivePdfRendererInput({
            documentKey,
            revisionStoreId,
            originalRevisionId,
            activeRevisionId,
            workingBytes,
          });
        if (!rendererInput || cancelled) return;

        lease = rendererInput.kind === 'source'
          ? await PdfRendererAdapter.acquireDocumentSource({
              source: rendererInput.source,
              cacheKey: rendererInput.cacheKey,
              signal: controller.signal,
            })
          : await PdfRendererAdapter.acquireDocument(
              rendererInput.bytes,
            );

        if (cancelled) {
          await releaseLease();
          return;
        }

        const doc = lease.doc;
        const basis = { documentKey, workingBytes, sessionGeneration };
        setLoadedPdf({ doc, ...basis, layout: useSessionStore.getState().pageGraph });
        setSharedPdfDoc(doc, basis);
      } catch (err) {
        await releaseLease();
        if (!cancelled) {
          setLoadError(String(err));
          setLoadedPdf(null);
          setSharedPdfDoc(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();

    return () => {
      cancelled = true;
      controller.abort(
        'PDF workspace document changed or unmounted',
      );
      void releaseLease();
    };
  }, [
    workingBytes,
    documentKey,
    revisionStoreId,
    originalRevisionId,
    activeRevisionId,
    sessionGeneration,
    setSharedPdfDoc,
  ]);

  React.useEffect(() => {
    if (!existingTextSelection) return;

    const selectionIsCurrent =
      existingTextSelection.revisionId
        === documentKey
      && Boolean(
        pageGraph?.pages.some(
          (page) =>
            page.pageId
            === existingTextSelection.pageId,
        ),
      );

    if (!selectionIsCurrent) {
      setExistingTextSelection(null);
    }
  }, [
    documentKey,
    existingTextSelection,
    pageGraph,
    setExistingTextSelection,
  ]);

  const pendingSinglePlacements = React.useRef(new Set<number>());
  const commitManualPlacement = React.useCallback(async (items: PdfAnnotation[]): Promise<boolean> => {
    const owner = captureDocumentMutationOwner();
    const settings = useAnnotationToolPreferences.getState();
    if (!items.length || owner.generation !== sessionGeneration || settings.storage === 'loading') return false;

    const { activeTool: tool, annotationPlacementVersion: version } = useEditorStore.getState();
    const origin = supportsAnnotationRepeat(tool)
      && (items[0].type === tool || (tool === 'comment' && items[0].type === 'sticky-note'))
      ? tool : null;
    const finishTool = () => {
      if (isDocumentSessionOwnerCurrent(owner) && useEditorStore.getState().annotationPlacementVersion === version) {
        useEditorStore.getState().setActiveTool('select');
      }
    };
    if (origin === 'perimeter-takeoff' && useEngineeringStore.getState().traceOwner) {
      try {
        const traced = finishEngineeringTrace(items[0]);
        if (traced) useCanvasPresentation.getState().showGeometry([traced.id], 'piping');
        return Boolean(traced);
      } catch (error) {
        useToastStore.getState().addToast({ type: 'error', title: 'Canvas trace not added', message: error instanceof Error ? error.message : String(error) });
        return false;
      } finally {
        finishTool();
      }
    }

    const branchDraft = origin === 'perimeter-takeoff' ? usePipingTableStore.getState().activeBranchDraft : null;
    const oneShot = origin !== null && (Boolean(branchDraft) || settings.tools[origin]?.keepSelected !== true);
    if (pendingSinglePlacements.current.has(version)) return false;
    if (oneShot) pendingSinglePlacements.current.add(version);
    const anchored = items.map((item) => {
      const pageId = owner.session.pageGraph?.pages[item.pageNumber - 1]?.pageId;
      return pageId ? { ...item, pageId } : item;
    });
    try {
      const committed = anchored.length === 1 ? await addAnnotation(anchored[0]) : await addManyAnnotations(anchored, 'Add annotations');
      if (!committed || !isDocumentSessionOwnerCurrent(owner)) return false;
      if (branchDraft && usePipingTableStore.getState().activeBranchDraft === branchDraft) {
        usePipingTableStore.getState().setActiveBranchDraft(null);
      }
      if (oneShot) finishTool();
      return true;
    } catch (error) {
      if (isDocumentSessionOwnerCurrent(owner)) {
        useToastStore.getState().addToast({ type: 'error', title: 'Annotation not added', message: error instanceof Error ? error.message : String(error) });
      }
      return false;
    } finally {
      if (oneShot) pendingSinglePlacements.current.delete(version);
    }
  }, [addAnnotation, addManyAnnotations, sessionGeneration]);

  // Line and polyline drafts only belong to the same tool activation and PDF.
  const [drawingOwner, setDrawingOwner] = React.useState({ annotationPlacementVersion, sessionGeneration, cadSheetActive });
  if (drawingOwner.annotationPlacementVersion !== annotationPlacementVersion || drawingOwner.sessionGeneration !== sessionGeneration || drawingOwner.cadSheetActive !== cadSheetActive) {
    setDrawingOwner({ annotationPlacementVersion, sessionGeneration, cadSheetActive });
    if (drawingLineStart !== null) setDrawingLineStart(null);
    if (drawingPolyline !== null) setDrawingPolyline(null);
    if (drawingLineCurrent !== null) setDrawingLineCurrent(null);
    if (activeSnapResult !== null) setActiveSnapResult(null);
    if (isAngleConstrained) setIsAngleConstrained(false);
  } else if (
    (drawingLineStart && drawingLineStart.pageNumber !== viewState.currentPage)
    || (drawingPolyline && drawingPolyline.pageNumber !== viewState.currentPage)
  ) {
    setDrawingLineStart(null);
    setDrawingPolyline(null);
    setDrawingLineCurrent(null);
    setActiveSnapResult(null);
    setIsAngleConstrained(false);
  }

  React.useEffect(() => {
    if (cadSheetActive) useCadModelingStore.getState().setActiveAnchor(drawingLineStart ?? drawingPolyline?.vertices.at(-1) ?? null);
  }, [cadSheetActive, drawingLineStart, drawingPolyline]);

  // Manage window multi-vertex polyline mousemove/Enter/Backspace/Escape listeners cleanly
  React.useEffect(() => {
    if (!drawingPolyline) return;

    const scale = viewState.zoom / 100;
    const verts = drawingPolyline.vertices;
    const lastVert = verts[verts.length - 1];

    const onMove = (e: MouseEvent) => {
      const pageEl = containerRef.current?.querySelector(`[data-page="${drawingPolyline.pageNumber}"]`);
      if (!pageEl || !lastVert) return;
      const rect = pageEl.getBoundingClientRect();
      const currentX = (e.clientX - rect.left) / scale;
      const currentY = (e.clientY - rect.top) / scale;

      const snapPoints = cadObjectSnap ? collectPageSnapPoints(annotations, drawingPolyline.pageNumber) : [];
      const resolved = resolveLineEndpoint(
        lastVert,
        { x: currentX, y: currentY },
        snapPoints,
        e.shiftKey,
        {
          gridMode: cadGridMode,
          gridSpacing: cadGridSpacing,
          isoplane: cadIsoplane,
          snapEnabled: cadGridSnap,
          ortho: cadOrtho,
          polarStepDeg: cadPolarStep,
        },
      );
      setActiveSnapResult(resolved.snapResult);
      setIsAngleConstrained(resolved.angleConstrained);
      setDrawingLineCurrent(resolved.point);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]'))) return;
      if (e.key === 'Escape') {
        setDrawingPolyline(null);
        setDrawingLineCurrent(null);
        setActiveSnapResult(null);
        setIsAngleConstrained(false);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        if (verts.length <= 1) {
          setDrawingPolyline(null);
          setDrawingLineCurrent(null);
        } else {
          setDrawingPolyline({ ...drawingPolyline, vertices: verts.slice(0, -1) });
        }
      } else if (e.key === 'Enter' && verts.length >= 2 &&
                 !e.repeat &&
                 useEditorStore.getState().annotationPlacementVersion === annotationPlacementVersion &&
                 useSessionStore.getState().viewState.currentPage === drawingPolyline.pageNumber) {
        e.preventDefault();
        const cal = getPageCalibration(drawingPolyline.pageNumber);
        const ann = buildPolylineAnnotation(drawingPolyline.pageNumber, verts, cal, annotations);
        setDrawingPolyline(null);
        setDrawingLineCurrent(null);
        setActiveSnapResult(null);
        setIsAngleConstrained(false);
        void commitManualPlacement([ann]);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    drawingPolyline,
    annotationPlacementVersion,
    viewState.zoom,
    annotations,
    cadGridMode,
    cadGridSpacing,
    cadIsoplane,
    cadGridSnap,
    cadObjectSnap,
    cadOrtho,
    cadPolarStep,
    getPageCalibration,
    commitManualPlacement,
  ]);

  // Manage window drawing-line preview mousemove/Escape key event listeners cleanly via React lifecycles
  React.useEffect(() => {
    if (!drawingLineStart) return;

    const scale = viewState.zoom / 100;

    const onMove = (e: MouseEvent) => {
      const pageEl = containerRef.current?.querySelector(`[data-page="${drawingLineStart.pageNumber}"]`);
      if (!pageEl) return;
      const rect = pageEl.getBoundingClientRect();
      const currentX = (e.clientX - rect.left) / scale;
      const currentY = (e.clientY - rect.top) / scale;

      const snapPoints = cadObjectSnap ? collectPageSnapPoints(annotations, drawingLineStart.pageNumber) : [];
      const resolved = resolveLineEndpoint(
        drawingLineStart,
        { x: currentX, y: currentY },
        snapPoints,
        e.shiftKey,
        {
          gridMode: cadGridMode,
          gridSpacing: cadGridSpacing,
          isoplane: cadIsoplane,
          snapEnabled: cadGridSnap,
          ortho: cadOrtho,
          polarStepDeg: cadPolarStep,
        },
      );
      const finalPoint = resolved.point;
      setActiveSnapResult(resolved.snapResult);
      setIsAngleConstrained(resolved.angleConstrained);

      setDrawingLineCurrent(finalPoint);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawingLineStart(null);
        setDrawingLineCurrent(null);
        setActiveSnapResult(null);
        setIsAngleConstrained(false);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    drawingLineStart,
    viewState.zoom,
    annotations,
    cadGridMode,
    cadGridSpacing,
    cadIsoplane,
    cadGridSnap,
    cadObjectSnap,
    cadOrtho,
    cadPolarStep,
  ]);

  useAnnotationPersistence({
    documentKey,
    workingBytes,
    annotations,
    setAnnotations,
    setRestoredCount,
    confirmRecovery: confirmAnnotationRecovery,
  });

  useWriterPersistence({
    documentKey,
  });

  React.useLayoutEffect(() => {
    if (!pdfDoc || !containerRef.current || viewState.fitMode === 'manual') return;

    let resizeTimer: number;

    const handleResize = async () => {
      if (!pdfDoc || !containerRef.current) return;
      try {
        const page = await pdfDoc.getPage(viewState.currentPage);
        const viewport = page.getViewport({ scale: 1 });
        const containerWidth = containerRef.current.clientWidth - 32;
        const containerHeight = containerRef.current.clientHeight - 32;

        if (viewState.fitMode === 'width') {
          const newZoom = (containerWidth / viewport.width) * 100;
          setZoom(Math.floor(newZoom));
        } else if (viewState.fitMode === 'page') {
          const scaleWidth = containerWidth / viewport.width;
          const scaleHeight = containerHeight / viewport.height;
          const newZoom = Math.min(scaleWidth, scaleHeight) * 100;
          setZoom(Math.floor(newZoom));
        }
      } catch {
        // Ignore viewport calculation failures during transitional renders.
      }
    };

    const observer = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => void handleResize(), 100);
    });

    observer.observe(containerRef.current);
    void handleResize();

    return () => {
      observer.disconnect();
      window.clearTimeout(resizeTimer);
    };
  }, [pdfDoc, viewState.fitMode, viewState.currentPage, setZoom]);

  const ocrNavigation = React.useRef<{
    targetId: string;
    requestedAt: number;
    generation: number;
    revealPending: boolean;
  } | null>(null);
  React.useLayoutEffect(() => {
    if (!pdfDoc || loading || !ocrReviewFocus || ocrReviewFocus.documentFingerprint !== documentKey) return;
    const { requestedAt, targetId, pageIndex } = ocrReviewFocus;
    const previous = ocrNavigation.current;
    // PDF updates rebind the retained highlight to the next revision. Its original
    // request time still identifies the navigation the reader already completed.
    if (previous?.generation === sessionGeneration && (previous.requestedAt > requestedAt
      || (previous.requestedAt === requestedAt && previous.targetId === targetId))) return;

    ocrNavigation.current = { targetId, requestedAt, generation: sessionGeneration, revealPending: true };
    if (useSessionStore.getState().viewState.currentPage !== pageIndex + 1) setPage(pageIndex + 1);
  }, [documentKey, loading, ocrReviewFocus, pdfDoc, sessionGeneration, setPage]);

  const revealOcrFocus = React.useCallback((focus: OcrReviewFocus, marker: HTMLElement) => {
    const request = ocrNavigation.current;
    const session = useSessionStore.getState();
    if (!request?.revealPending || request.generation !== getDocumentSessionGeneration()
      || request.requestedAt !== focus.requestedAt || request.targetId !== focus.targetId
      || session.documentKey !== focus.documentFingerprint || session.viewState.currentPage !== focus.pageIndex + 1) return;
    request.revealPending = false;
    markProgrammaticScroll();
    marker.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [markProgrammaticScroll]);

  const handledSearchNavigation = React.useRef<SearchNavigationRequest | null>(null);
  const pendingSearchReveal = React.useRef<SearchNavigationRequest | null>(null);
  React.useLayoutEffect(() => {
    if (!searchNavigation) {
      pendingSearchReveal.current = null;
      return;
    }
    if (!pdfDoc || loading || handledSearchNavigation.current === searchNavigation) return;
    handledSearchNavigation.current = searchNavigation;
    if (searchNavigation.revisionId && searchNavigation.revisionId !== activeRevisionId) return;

    pendingSearchReveal.current = searchNavigation;
    setPage(searchNavigation.pageNumber);
  }, [activeRevisionId, loading, pdfDoc, searchNavigation, setPage]);

  const revealSearchHit = React.useCallback((request: SearchNavigationRequest) => {
    if (pendingSearchReveal.current !== request || useSessionStore.getState().viewState.currentPage !== request.pageNumber) return;
    const hit = document.getElementById(`search-hit-${request.hitId}`);
    if (!hit || !containerRef.current?.contains(hit)) return;
    pendingSearchReveal.current = null;
    markProgrammaticScroll();
    hit.scrollIntoView?.({ behavior: 'smooth', block: 'center', inline: 'nearest' });
  }, [markProgrammaticScroll]);

  const selectExistingText =
    React.useCallback(
      (
        pageNumber: number,
        pageId: string,
        sourceIndex: number,
        nativeSpan?: ExistingTextSpan,
      ) => {
        if (!documentKey) {
          return;
        }

        setExistingTextSelection({
          revisionId:
            documentKey,
          pageId,
          sourceIndex,
          ...(nativeSpan ? { nativeSpan } : {}),
        });
        setInspectorTab('text');
        setPage(pageNumber);

        if (isMobile) {
          setMobileSheetOpen(true);
        } else {
          setRightPanelVisible(true);
        }
      },
      [
        documentKey,
        isMobile,
        setExistingTextSelection,
        setInspectorTab,
        setMobileSheetOpen,
        setPage,
        setRightPanelVisible,
      ],
    );

  if (!workingBytes && !activeRevisionId) {
    return (
      <div
        className="flex h-full flex-col items-center overflow-y-auto bg-slate-100 p-4 dark:bg-slate-950/50"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
          }
        }}
        onDrop={(event) => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            const file = event.dataTransfer.files?.[0];
            if (file) {
              setLoadError(null);
              void (async () => {
                try {
                  const { result, cancelledByPasswordPrompt } = await openWithPasswordRetry(
                    (password) => admitAndOpenPdfFile(file, 'WORKSPACE_PICKER', {
                      recoverEditableWriter: true,
                      ...(password !== undefined ? { password } : {}),
                    }),
                    file.name,
                  );
                  if (result.outcome !== 'ACCEPTED' && !cancelledByPasswordPrompt) {
                    setLoadError(firstAdmissionErrorMessage(result) ?? 'PDF opening was cancelled.');
                  }
                } catch (err) {
                  setLoadError(String(err));
                }
              })();
            }
          }
        }}
      >
        <div className={[
          "my-auto flex w-full shrink-0 flex-col items-center justify-center bg-white text-center dark:bg-slate-900",
          isMobile
            ? "p-6 rounded-xl border border-slate-200 dark:border-slate-800"
            : "p-12 border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-xl max-w-md"
        ].join(' ')}>
          <div className="w-16 h-16 bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 rounded-full flex items-center justify-center mb-6">
            <UploadCloud className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100 mb-2">
            Open a PDF to get started
          </h2>
          {!isMobile && (
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-1">
              Drag &amp; drop a file here, or click below.
            </p>
          )}
          <p className="text-xs text-slate-400 dark:text-slate-500 mb-8">
            Supports PDF up to 100 MB.
          </p>
          {loadError ? (
            <p role="alert" data-testid="open-pdf-failure" className="mb-4 max-w-sm text-sm text-red-700 dark:text-red-300">
              Unable to open PDF: {loadError}
            </p>
          ) : null}
          <div className={isMobile ? 'flex flex-col gap-2.5 w-full' : 'flex flex-wrap items-center justify-center gap-2.5'}>
            <button
              className={[
                "bg-blue-600 hover:bg-blue-700 text-white rounded-md font-medium transition-colors cursor-pointer",
                isMobile ? "w-full h-14 text-base" : "px-5 py-2 text-sm"
              ].join(' ')}
              onClick={handleBrowse}
              disabled={openingFile||sampleLoading}
            >
              {openingFile ? 'Opening PDF…' : 'Browse Files'}
            </button>
            {openingFile && <span role="status" className="sr-only">Opening the selected PDF.</span>}
            <button
              type="button"
              className={[
                "bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-md font-medium transition-colors cursor-pointer",
                isMobile ? "w-full h-12 text-sm" : "px-4 py-2 text-sm"
              ].join(' ')}
              disabled={sampleLoading}
              onClick={(event) => openBlankDocumentDialog('pdf', event.currentTarget)}
            >
              New Blank Document
            </button>
            <button
              type="button"
              disabled={mockLoading||sampleLoading}
              className={[
                "bg-white hover:bg-slate-50 dark:bg-slate-900 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded-md font-medium transition-colors cursor-pointer disabled:opacity-50",
                isMobile ? "w-full h-12 text-sm" : "px-4 py-2 text-sm"
              ].join(' ')}
              onClick={() => { void openMockPdf(); }}
            >
              {mockLoading ? 'Loading Sample…' : 'Try Sample PDF'}
            </button>
            <button type="button" onClick={()=>void openRegionSample()} disabled={sampleLoading||openingFile||mockLoading}
              className="rounded-md border border-sky-300 px-4 py-2 text-sm font-medium text-sky-800 disabled:opacity-50 dark:border-sky-800 dark:text-sky-200">
              {openingSample === 'practice' ? 'Opening practice project…' : 'Try Source Regions sample'}
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Practice CAD and OCR with a synthetic drawing and scanned table. No upload needed.</p>
          <button
            type="button"
            onClick={() => void openBenchmarkPdf()}
            disabled={sampleLoading || openingFile || mockLoading}
            aria-describedby="benchmark-pdf-description"
            className={[
              "mt-4 inline-flex items-center justify-center gap-2 rounded-md border border-violet-300 px-4 py-2 text-sm font-medium text-violet-800 hover:bg-violet-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-500 disabled:opacity-50 dark:border-violet-700 dark:text-violet-200 dark:hover:bg-violet-950/40",
              isMobile ? "h-12 w-full" : ""
            ].join(' ')}
          >
            <TestTube className="h-4 w-4 shrink-0" aria-hidden="true" />
            {openingSample === 'benchmark' ? 'Opening benchmark PDF…' : 'Open benchmark PDF'}
          </button>
          <p id="benchmark-pdf-description" className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            Test OCR, Canvas V3, and tables on an eight-page sample.
          </p>
          {openingSample === 'benchmark' && <span role="status" className="sr-only">Opening the benchmark PDF.</span>}
          {!isMobile && (
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-3">
              or paste a file with <kbd className="font-mono bg-slate-100 dark:bg-slate-800 px-1 rounded">⌘V</kbd>
            </p>
          )}
        </div>
      </div>
    );
  }

  if (loading && !keepRevisionHost) {
    return <div className="h-full flex items-center justify-center text-slate-500">Loading PDF…</div>;
  }

  if (loadError) {
    return <div className="h-full flex items-center justify-center text-red-600">Failed to load PDF: {loadError}</div>;
  }

  if (!pdfDoc && !keepRevisionHost) return null;

  const renderPage = (index: number) => {
    const pageNumber = index + 1;
    const pageNode =
      pageGraph?.pages[index]
      ?? null;
    const selectedExistingTextSourceIndex =
      existingTextSelection
      && documentKey
      && pageNode
      && existingTextSelection.revisionId
        === documentKey
      && existingTextSelection.pageId
        === pageNode.pageId
        ? existingTextSelection.sourceIndex
        : null;

    return (
      <div key={pageNode?.pageId ?? pageNumber} data-workspace-page-slot={pageNumber} data-workspace-page-id={pageNode?.pageId} style={viewState.viewMode === 'continuous'
        ? { width: 'max-content', minWidth: '100cqw', display: 'flex', justifyContent: 'center', padding: '16px 32px' }
        : { width: 'fit-content', margin: '16px auto', padding: '16px 32px' }}>
        {pdfDoc ? <PageSurfaceMemo
          doc={pdfDoc}
          layoutSize={workspacePageSize(pageNode, viewState.zoom / 100)}
          documentKey={documentKey}
          pageNumber={pageNumber}
          scale={viewState.zoom / 100}
          activeTool={activeTool}
          pageAnnotations={pageAnnotationsMap.get(pageNumber) ?? emptyPageAnnotations}
          selectedAnnotationIds={selectedAnnotationIds}
          drawingLineStart={drawingLineStart}
          drawingPolyline={drawingPolyline}
          drawingLineCurrent={drawingLineCurrent}
          setDrawingLineStart={setDrawingLineStart}
          setDrawingPolyline={setDrawingPolyline}
          setDrawingLineCurrent={setDrawingLineCurrent}
          activeSnapResult={
            drawingLineStart?.pageNumber === pageNumber || drawingPolyline?.pageNumber === pageNumber
              ? activeSnapResult
              : null
          }
          isAngleConstrained={
            drawingLineStart?.pageNumber === pageNumber || drawingPolyline?.pageNumber === pageNumber
              ? isAngleConstrained
              : false
          }
          cadGridMode={cadGridMode}
          cadIsoplane={cadIsoplane}
          cadGridSpacing={cadGridSpacing}
          cadGridSnap={cadGridSnap}
          cadSheetActive={cadSheetActive}
          cadObjectSnap={cadObjectSnap}
          cadOrtho={cadOrtho}
          cadPolarStep={cadPolarStep}
          calibration={getPageCalibration(pageNumber)}
          guidedSelecting={drawingGuided}
          guidedReviewing={Boolean(guidedState?.crop)}
          guidedCrop={guidedState?.crop?.pageNumber===pageNumber ? guidedState.crop : undefined}
          onGuidedCrop={acceptGuidedCrop}
          onActivate={() => setPage(pageNumber)}
          onRevealSearchHit={revealSearchHit}
          onRevealOcrFocus={revealOcrFocus}
          cadLocation={!is3DOpen && cadLocation && pageNumber === viewState.currentPage
            && pageNumber === cadLocation.pageNumber && pageNode?.pageId === cadLocation.pageId
            && isDocumentMutationOwnerCurrent(cadLocation.owner) ? cadLocation : null}
          onRevealCadLocation={revealCadLocation}
          existingTextPageId={
            pageNode?.pageId
            ?? null
          }
          selectedExistingTextSourceIndex={
            selectedExistingTextSourceIndex
          }
          selectedNativeSpan={selectedExistingTextSourceIndex !== null ? existingTextSelection?.nativeSpan : undefined}
          onSelectExistingText={
            selectExistingText
          }
          onDeselectExistingText={() => setExistingTextSelection(null)}
          onCreateAnnotation={(annotation) => commitManualPlacement([annotation])}
          onCreateManyAnnotations={commitManualPlacement}
          onSetSingleSelection={(id) => {
            setSelection([id]);
            setActiveAnnotationId(id);
          }}
          onToggleSelection={toggleSelection}
          onSetSelection={setSelection}
          onClearSelection={clearSelection}
          onCommitAnnotation={updateAnnotation}
          onCommitManyAnnotations={(updates) => {
            updateManyAnnotations(updates);
          }}
        /> : <div aria-hidden="true" data-revision-layout-placeholder={pageNumber}
          className="relative bg-white dark:bg-slate-900 shadow-md mb-8"
          style={workspacePageSize(pageNode, viewState.zoom / 100)}>
            <PageThumbnailPlaceholder pageNumber={pageNumber} documentKey={documentKey}
              {...workspacePageSize(pageNode, viewState.zoom / 100)} isRapidScrolling={false} />
          </div>}
      </div>
    );
  };

  const renderSingle = () => (
    <div style={{ width: 'fit-content', margin: '16px auto', padding: '16px 32px' }}>
      {renderPage(viewState.currentPage - 1)}
    </div>
  );

  const renderTwoPage = () => {
    const pages: React.ReactNode[] = [];
    let i = 0;
    while (i < displayPageCount) {
      if (i === 0) {
        pages.push(
          <div key={`spread-${i}`} className="flex justify-center gap-8 mb-8 w-full">
            <div className="flex-1 flex justify-end" />
            <div className="flex-1 flex justify-start">{renderPage(i)}</div>
          </div>,
        );
        i += 1;
      } else {
        const leftIndex = i;
        const rightIndex = i + 1 < displayPageCount ? i + 1 : null;
        pages.push(
          <div key={`spread-${i}`} className="flex justify-center gap-8 mb-8 w-full max-w-[2000px]">
            <div className="flex-1 flex justify-end">{renderPage(leftIndex)}</div>
            <div className="flex-1 flex justify-start">
              {rightIndex !== null ? renderPage(rightIndex) : null}
            </div>
          </div>,
        );
        i += 2;
      }
    }

    const currentSpreadIndex =
      viewState.currentPage === 1 ? 0 : Math.floor(viewState.currentPage / 2);

    return <div style={{ width: 'fit-content', margin: '16px auto', padding: '16px 32px' }}>{pages[currentSpreadIndex]}</div>;
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if ((is3DOpen && !cadSheetActive) || activeTool !== 'hand' || !event.isPrimary || event.button !== 0) return;
    // A Pan gesture must not capture clicks meant for an editor or command
    // button. Capturing here retargets pointer-up and prevents that click.
    if (event.target instanceof Element && event.target.closest(
      'button, input, textarea, select, a[href], [contenteditable]:not([contenteditable="false"]), [data-testid="inline-existing-text-editor"]',
    )) return;
    setIsPanning(true);
    lastPanPos.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const origin = lastPanPos.current;
    if (activeTool !== 'hand' || !origin || event.pointerId !== origin.pointerId) return;
    event.currentTarget.scrollBy(origin.x - event.clientX, origin.y - event.clientY);
    lastPanPos.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (lastPanPos.current?.pointerId !== event.pointerId) return;
    setIsPanning(false);
    lastPanPos.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const loadingOriginalAnnotations = isNativeAnnotationLoadPending(nativeIntegrity, documentKey);
  const close3D = () => {
    setShowScaleDialog(false);
    setSourceOcrGeneration(null);
    setNarrowPdfAt({ request: takeoffRequest, canvas: false });
    useCanvasPresentation.getState().close();
    requestAnimationFrame(() => focusPdfTool?.('canvas-workspace'));
  };

  const locateCadSourcePath = (preview: SourceScenePreview, pathId: string) => {
    if ((!preview.independentPage && useSourceSceneStore.getState().preview !== preview) || !isDocumentMutationOwnerCurrent(preview.owner)) return;
    const { scene, owner } = preview;
    const path = scene.paths.find(candidate => candidate.id === pathId);
    const pageId = owner.session.pageGraph?.pages[scene.pageNumber - 1]?.pageId;
    const bounds = path && selectionBounds(path.bounds, scene.region, { x: 0, y: 0 }, path.strokeWidth);
    if (!pageId || !bounds) return;
    setCadLocation({ requestId: Symbol(), owner, pageNumber: scene.pageNumber, pageId, bounds });
    closeTakeoffWorkspace();
    close3D();
    if (useSessionStore.getState().viewState.currentPage !== scene.pageNumber) setPage(scene.pageNumber);
  };

  const stopSheetDrafting = () => {
    setShowScaleDialog(false);
    useCanvasPresentation.getState().closeSheetDrafting();
  };

  const pdfPane = (
    <div
      ref={containerRef}
      id="workspace-scroll-container"
      onPointerMoveCapture={cadSheetActive ? event => {
        const page = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-page]') : null;
        if (!page) return;
        const bounds = page.getBoundingClientRect();
        const scale = viewState.zoom / 100;
        useCadModelingStore.getState().updateCursor({
          screen: { x: event.clientX, y: event.clientY },
          world: { x: (event.clientX - bounds.left) / scale, y: (event.clientY - bounds.top) / scale },
        });
      } : undefined}
      onKeyDown={event => {
        if (!cadSheetActive || event.defaultPrevented || event.target instanceof Element
          && event.target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
        const cad = useCadModelingStore.getState();
        const handle = event.key === 'F3' && !event.shiftKey ? cad.toggleObjectSnap
          : event.key === 'F5' && cadGridMode === 'isometric' ? useEditorStore.getState().cycleCadIsoplane
          : event.key === 'F7' ? toggleSheetGrid
          : event.key === 'F8' ? cad.toggleOrtho
          : event.key === 'F9' ? toggleSheetGridSnap
          : event.key === 'F10' ? cad.togglePolarTracking : null;
        if (handle && !event.altKey && !event.ctrlKey && !event.metaKey) {
          event.preventDefault(); event.stopPropagation(); handle(); return;
        }
        if (event.key === 'Escape' && !drawingLineStart && !drawingPolyline) {
          event.preventDefault(); event.stopPropagation(); stopSheetDrafting();
        }
      }}
      className={`relative flex flex-col h-full bg-slate-200 dark:bg-slate-950 overflow-hidden ${
        activeTool === 'hand' ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : ''
      }`}
      onDragEnter={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          dragCounterRef.current += 1;
          setIsDraggingExternal(true);
        }
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDragLeave={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          dragCounterRef.current -= 1;
          if (dragCounterRef.current <= 0) {
            dragCounterRef.current = 0;
            setIsDraggingExternal(false);
          }
        }
      }}
      onDrop={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          dragCounterRef.current = 0;
          setIsDraggingExternal(false);
          if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
            void handleExternalFileDrop(event.dataTransfer.files);
          }
        }
      }}
    >
      {isDraggingExternal && (
        <div
          data-testid="viewport-drop-overlay"
          className="absolute inset-0 z-50 pointer-events-none bg-blue-500/10 backdrop-blur-[1px] border-4 border-dashed border-blue-500 flex flex-col items-center justify-center transition-all"
        >
          <div className="bg-white dark:bg-slate-900 shadow-2xl rounded-2xl p-6 flex flex-col items-center gap-3 border border-blue-200 dark:border-blue-800 pointer-events-none">
            <div className="w-12 h-12 rounded-full bg-blue-100 dark:bg-blue-900/40 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <UploadCloud className="w-6 h-6" />
            </div>
            <p className="text-base font-semibold text-slate-800 dark:text-slate-100">
              Drop PDF to insert into document
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Target: Page {viewState.currentPage} of {displayPageCount}
            </p>
          </div>
        </div>
      )}
      {annotationRecovery && (
        <Modal isOpen title="Restore unsaved annotations?" onClose={declineAnnotationRecovery}>
          <p className="text-slate-700 dark:text-slate-200">
            This PDF has {annotationRecovery.count} unsaved annotation {annotationRecovery.count === 1 ? 'change' : 'changes'} from a previous session.
            Open as saved to leave those changes in recovery.
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={declineAnnotationRecovery}
              className="rounded-md border border-slate-300 px-3 py-2 font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200">
              Open as saved
            </button>
            <button type="button" onClick={() => annotationRecovery.settle(true)}
              className="rounded-md bg-blue-700 px-3 py-2 font-semibold text-white hover:bg-blue-800">
              Restore annotations
            </button>
          </div>
        </Modal>
      )}
      {loadingOriginalAnnotations && !annotationRecovery && (
        <div role="status" className="pointer-events-none absolute right-3 top-3 z-40 max-w-[calc(100%-1.5rem)] rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
          Loading original PDF annotations… Markup and Save are temporarily paused.
        </div>
      )}
      {restoredCount > 0 && !loadingOriginalAnnotations && (
        <div className="sticky top-0 z-50 flex items-center gap-3 bg-amber-50 border-b border-amber-200 px-4 py-2 text-sm text-amber-800 shadow-sm">
          <span>📋 {restoredCount} annotation {restoredCount === 1 ? 'change' : 'changes'} restored from the previous session.</span>
          <button
            className="ml-auto text-xs underline hover:text-amber-900 shrink-0"
            onClick={() => setRestoredCount(0)}
            aria-label="Dismiss recovery notice"
            title="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        {acroFormFieldCount > 0 && (
          <div
            data-testid="acroform-status-controls"
            className="flex shrink-0 items-center justify-end gap-2 border-b border-slate-200 bg-white/95 px-3 py-1.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/95 dark:text-slate-300"
          >
            <span className="px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 font-medium">
              Fillable Form · {acroFormFieldCount} field{acroFormFieldCount === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              onClick={toggleAcroFormHighlight}
              className={`px-2 py-0.5 rounded border text-[11px] font-medium cursor-pointer transition-colors ${
                acroFormHighlightFields
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              Highlight Fields
            </button>
            {acroFormDirtyCount > 0 && (
              <button
                type="button"
                onClick={resetAcroFormValues}
                className="px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-medium cursor-pointer"
              >
                Reset Form ({acroFormDirtyCount})
              </button>
            )}
          </div>
        )}

        {drawingGuided && pdfDoc && <section aria-label="Select PDF area" className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-white p-2 dark:border-slate-800 dark:bg-slate-950">
          <h2 ref={cropInstruction} tabIndex={-1} className="mr-auto text-sm font-semibold">
            {guidedTool==='mto'?'Read MTO: drag around the material table':guidedTool==='ocr'?'Region based OCR: drag around the content':guidedTool==='chart'?'Chart to Table: drag around the chart and axes':'1. Drag a rectangle on the PDF'}
          </h2>
          <button type="button" aria-label="Previous PDF page" disabled={viewState.currentPage<=1}
            className="rounded border px-2 py-1 text-xs disabled:opacity-50" onClick={()=>setPage(viewState.currentPage-1)}>Previous</button>
          <span className="text-xs">Page {viewState.currentPage} / {pdfDoc.numPages}</span>
          <button type="button" aria-label="Next PDF page" disabled={viewState.currentPage>=pdfDoc.numPages}
            className="rounded border px-2 py-1 text-xs disabled:opacity-50" onClick={()=>setPage(viewState.currentPage+1)}>Next</button>
          <button type="button" className="rounded border px-2 py-1 text-xs" onClick={()=>{
            const pageNumber=viewState.currentPage;
            void pdfDoc.getPage(pageNumber).then(page=>{
              const {width,height}=page.getViewport({scale:1});
              setGuided(previous=>previous && previous===guidedState && isDocumentMutationOwnerCurrent(previous.owner)
                ? {...previous,crop:{pageNumber,rect:{x:0,y:0,width,height}}} : previous);
            }).catch(()=>useToastStore.getState().addToast({type:'error',title:'Page could not be selected',message:'Try selecting this page again.'}));
          }}>Use whole page</button>
          <button type="button" className="rounded border px-2 py-1 text-xs" onClick={cancelGuided}>Cancel</button>
        </section>}
        {/* Keep the PDF viewport mounted to preserve its scroll and edit state across 3D. */}
        <div
          ref={pdfScrollRef}
          data-vlist-wrapper="true"
          role="region"
          aria-label="PDF viewport"
          tabIndex={0}
          onPointerDownCapture={viewport.onScrollGesture}
          onWheelCapture={viewport.onScrollGesture}
          onScroll={viewport.onHostScroll}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onLostPointerCapture={handlePointerUp}
          className="min-h-0 min-w-0 flex-1 overflow-auto"
          style={{ containerType: 'inline-size', touchAction: activeTool === 'hand' ? 'none' : undefined }}
        >
          {viewState.viewMode === 'continuous' ? (
            <div style={{ minWidth: widestPage > 0 ? Math.ceil(widestPage * viewState.zoom / 100) + 64 : undefined }}>
              <Virtualizer
                ref={vlistRef}
                scrollRef={pdfScrollRef}
                bufferSize={400}
                onScroll={viewport.onScroll}
                onScrollEnd={viewport.onScrollEnd}
              >
                {Array.from({ length: displayPageCount }, (_, index) => renderPage(index))}
              </Virtualizer>
            </div>
          ) : viewState.viewMode === 'single' ? (
            renderSingle()
          ) : (
            renderTwoPage()
          )}
        </div>


        {!guidedState && takeoffOpen && !is3DOpen && <button type="button" onClick={() => setNarrowPdfAt(null)}
          className="absolute bottom-4 left-4 z-40 rounded border bg-white px-2 py-1 text-xs dark:bg-slate-900 @[40rem]:hidden">Show MTO Takeoff</button>}
      </div>

      {cadSheetActive && !guidedState && (
        <section aria-label="CAD &amp; Scale controls" className="order-first shrink-0 border-b bg-white dark:bg-slate-950">
          <header className="flex flex-wrap items-center gap-2 p-2 text-xs">
            <button type="button" className="min-h-7 rounded border px-2" onClick={stopSheetDrafting}>Back to Canvas</button>
            <button type="button" className="min-h-7 rounded border px-2" onClick={close3D}>Exit to PDF</button>
            <h2 ref={cadSheetHeading} tabIndex={-1} className="font-semibold">CAD &amp; Scale</h2>
            <span className="text-slate-500">Draft on the PDF sheet</span>
          </header>
          <div role="toolbar" aria-label="CAD sheet tools" className="flex flex-wrap items-center gap-1 px-2 pb-2 text-xs">
            {([['select','Select'],['line','Line'],['arrow','Arrow'],['shape-rect','Rectangle'],
              ['shape-polygon','Polygon'],['perimeter-takeoff','Polyline']] as const)
              .map(([tool,label]) => <button key={tool} type="button" aria-pressed={activeTool === tool}
                className="min-h-7 rounded border px-2 aria-pressed:bg-blue-100 dark:aria-pressed:bg-blue-950"
                onClick={() => useEditorStore.getState().setActiveTool(tool)}>{label}</button>)}
            <DrawingScaleBar calibration={getPageCalibration(viewState.currentPage)} scale={viewState.zoom / 100}
              onOpenCalibration={() => setShowScaleDialog(true)} />
            <CadDraftingToolbar enableShortcuts={false} />
          </div>
          <div className="overflow-x-auto px-2 pb-2">
            <ContinuousModelingHud enableShortcuts={false} className="!static !translate-x-0 w-max"
              sheetGrid={{ visible: cadGridMode !== 'none', snap: cadGridMode !== 'none' && cadGridSnap,
                toggleVisible: toggleSheetGrid, toggleSnap: toggleSheetGridSnap }} />
          </div>
        </section>
      )}
      {cadSheetActive && showScaleDialog && pdfDoc && (
        <ScaleCalibrationDialog
          isOpen={showScaleDialog}
          currentPage={viewState.currentPage}
          totalDocumentPages={pdfDoc.numPages}
          currentCalibration={resolvePageDisplayCalibration(
            pageCalibrations[viewState.currentPage],
            annotations,
            viewState.currentPage,
          )}
          defaultRescaleGeometry={detectDefaultRescaleGeometry(viewState.currentPage)}
          onClose={() => setShowScaleDialog(false)}
          onApplyWithMode={(cal, scope, opts) =>
            applyPageScaleCalibration(viewState.currentPage, cal, scope, opts)}
        />
      )}

      {stagedInsert && pdfDoc && (
        <InsertPdfDialog
          isOpen={true}
          donorFileName={stagedInsert.donor.fileName}
          donorPageCount={stagedInsert.donor.pageCount}
          currentPage={viewState.currentPage}
          totalDocumentPages={pdfDoc.numPages}
          initialPlacement="after"
          onClose={() => {
            stagedInsert.controller.abort('dialog closed');
            setStagedInsert(null);
          }}
          onConfirm={(config) => {
            const staged = stagedInsert;
            setStagedInsert(null);
            void executeInsertPdf(staged, config);
          }}
        />
      )}
    </div>
  );
  const showCanvasWorkspace = !cadSheetActive && !tracingEngineering && (Boolean(guidedState?.output) || (!guidedState && (is3DOpen || sourceRegionRequest!==null)));
  if(showCanvasWorkspace&&canvasVisitedGeneration!==sessionGeneration)setCanvasVisitedGeneration(sessionGeneration);
  const closeEngineeringCanvas = () => {
    closeTakeoffWorkspace();
    close3D();
    if(guidedState?.output)cancelGuided();
  };
  const takeoffPane = takeoffOpen && !is3DOpen && sourceRegionRequest===null ? (
    <EngineeringTakeoffPane onAddGeometry={openTakeoffGeometrySources} onShowPdf={()=>setNarrowPdfAt({request:takeoffRequest,canvas:false})}
      onClose={()=>{closeTakeoffWorkspace();setNarrowPdfAt(null);requestAnimationFrame(()=>focusPdfTool?.('takeoff'));}}/>
  ) : null;
  const canvasPane = showCanvasWorkspace||canvasVisitedGeneration===sessionGeneration ? (
    <EngineeringWorkspacePane key={sessionGeneration} visible={showCanvasWorkspace} pageNumber={viewState.currentPage} pdf={pdfDoc ?? null}
      convertedDrawing={guidedState?.output&&<GuidedCanvasResult pdf={guidedState.pdf} owner={guidedState.owner} output={guidedState.output}
        onBack={cancelGuided} onLocateSourcePath={locateCadSourcePath}/>}
      sourceRegionRequest={sourceRegionRequest} sourceRegionMode={sourceRegionMode}
      sourceRevision={`${sessionGeneration}:${documentKey}:${activeRevisionId}`} sampleTour={sampleGeneration===sessionGeneration}
      onLocateSourcePath={locateCadSourcePath}
      onOpenSaveProject={() => { closeEngineeringCanvas(); useEditorStore.getState().setActiveMode('write'); }}
      onOpenTakeoff={page=>{if(page!==undefined)setPage(page);handOffGuided();setSourceOcrGeneration(null);openTakeoffWorkspace();}}
      onOcrSidebar={()=>setSourceOcrGeneration(sessionGeneration)}
      onOpenSheetDrafting={() => { setShowScaleDialog(false); useCanvasPresentation.getState().openSheetDrafting(); }}
      onClose={closeEngineeringCanvas}/>
  ) : null;
  return <div className="relative flex h-full min-h-0 min-w-0 flex-col" data-guided-canvas-focus={(guidedState||showCanvasWorkspace||cadSheetActive)&&sourceOcrGeneration!==sessionGeneration?'':undefined}
    onKeyDown={event=>{
      if(!guidedState||event.key!=='Escape'||event.defaultPrevented||event.target instanceof HTMLSelectElement)return;
      event.stopPropagation();cancelGuided();
    }}>
    <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="min-h-0 min-w-0 flex-1">
        <EngineeringSplit pdf={pdfPane} engineering={takeoffPane} showPdfOnNarrow={tracingEngineering || showPdfOnNarrow}
          focus={showCanvasWorkspace || guidedState?.output ? 'canvas' : guidedState || cadSheetActive ? 'pdf' : undefined}
          pdfLabel={cadSheetActive ? 'Canvas CAD sheet' : 'Normal PDF'} />
      </div>
      {canvasPane&&<div hidden={!showCanvasWorkspace} inert={!showCanvasWorkspace}
        className="dedicated-canvas-workspace absolute inset-0 z-10 flex min-h-0 min-w-0"
        style={!showCanvasWorkspace?{display:'none'}:undefined}
        data-testid={showCanvasWorkspace?'dedicated-canvas-workspace':undefined}>{canvasPane}</div>}
      {showGuidedDock && <GuidedEnggDock
        title={guidedTool ? pdfEnggLabels[guidedTool] : pdfEnggLabels.canvas}
        collapsed={guidedPanelCollapsed}
        onToggle={()=>setGuidedPanelCollapsed(value=>!value)}>
        {pdfDoc && guidedState?.tool==='canvas' && guidedState.crop && !guidedState.output && <GuidedCanvasReview
          pdf={pdfDoc} owner={guidedState.owner} crop={guidedState.crop}
          onCancel={cancelGuided} onRedraw={redrawGuided}
          onOpen={output=>setGuided(previous=>previous===guidedState ? { ...previous, output } : previous)}/>}
        {pdfDoc&&workingGuided?.crop&&workingGuided.tool!=='canvas'&&<GuidedPdfRegionWork
          tool={workingGuided.tool} pdf={pdfDoc} owner={workingGuided.owner} crop={workingGuided.crop}
          onBack={cancelGuided} onRedraw={redrawGuided} onHandoff={handOffGuided}/>}
      </GuidedEnggDock>}
    </div>
  </div>;

};

interface PageSurfaceProps {
  doc: PDFDocumentProxy;
  layoutSize?: { width: number; height: number };
  documentKey?: string | null;
  pageNumber: number;
  scale: number;
  activeTool: string;
  pageAnnotations: PdfAnnotation[];
  selectedAnnotationIds: string[];
  existingTextPageId: string | null;
  selectedExistingTextSourceIndex: number | null;
  selectedNativeSpan?: ExistingTextSpan;
  onActivate: () => void;
  onSelectExistingText: (
    pageNumber: number,
    pageId: string,
    sourceIndex: number,
    nativeSpan?: ExistingTextSpan,
  ) => void;
  onDeselectExistingText?: () => void;
  onRevealSearchHit?: (request: SearchNavigationRequest) => void;
  onRevealOcrFocus?: (focus: OcrReviewFocus, marker: HTMLElement) => void;
  guidedSelecting?: boolean;
  guidedReviewing?: boolean;
  guidedCrop?: GuidedCrop;
  onGuidedCrop?: (crop: GuidedCrop) => void;
  cadLocation?: CadSourceLocation | null;
  onRevealCadLocation?: (location: CadSourceLocation, marker: HTMLElement) => void;
  onCreateAnnotation: (annotation: PdfAnnotation) => void | Promise<boolean>;
  onCreateManyAnnotations: (annotations: PdfAnnotation[]) => void | Promise<boolean>;
  onSetSingleSelection: (id: string) => void;
  onToggleSelection: (id: string) => void;
  onSetSelection: (ids: string[]) => void;
  onClearSelection: () => void;
  onCommitAnnotation: (id: string, patch: Partial<PdfAnnotation>) => void | Promise<void>;
  onCommitManyAnnotations: (updates: Array<{ id: string; data: Partial<PdfAnnotation> }>) => void;
  drawingLineStart: { pageNumber: number; x: number; y: number } | null;
  drawingPolyline?: { pageNumber: number; vertices: Point2D[] } | null;
  drawingLineCurrent: { x: number; y: number } | null;
  setDrawingLineStart: (val: { pageNumber: number; x: number; y: number } | null) => void;
  setDrawingPolyline?: (val: { pageNumber: number; vertices: Point2D[] } | null) => void;
  setDrawingLineCurrent: (val: { x: number; y: number } | null) => void;
  activeSnapResult?: SnapResult | null;
  isAngleConstrained?: boolean;
  cadGridMode?: CadGridMode;
  cadIsoplane?: IsoplaneMode;
  cadGridSpacing?: number;
  cadGridSnap?: boolean;
  cadSheetActive?: boolean;
  cadObjectSnap?: boolean;
  cadOrtho?: boolean;
  cadPolarStep?: number;
  calibration?: ScaleCalibration;
}

export const PageSurface: React.FC<PageSurfaceProps> = ({
  doc,
  layoutSize,
  documentKey,
  pageNumber,
  scale,
  activeTool,
  pageAnnotations,
  selectedAnnotationIds,
  existingTextPageId,
  selectedExistingTextSourceIndex,
  selectedNativeSpan,
  onActivate,
  onSelectExistingText,
  onDeselectExistingText,
  onRevealSearchHit,
  onRevealOcrFocus,
  guidedSelecting, guidedReviewing, guidedCrop, onGuidedCrop,
  cadLocation,
  onRevealCadLocation,
  onCreateAnnotation: createAnnotation,
  onCreateManyAnnotations: createManyAnnotations,
  onSetSingleSelection,
  onToggleSelection,
  onSetSelection,
  onClearSelection,
  onCommitAnnotation: commitAnnotation,
  onCommitManyAnnotations: commitManyAnnotations,
  drawingLineStart,
  drawingPolyline,
  drawingLineCurrent,
  setDrawingLineStart,
  setDrawingPolyline,
  setDrawingLineCurrent,
  activeSnapResult,
  isAngleConstrained,
  cadGridMode = 'none',
  cadIsoplane = 'all',
  cadGridSpacing = 20,
  cadGridSnap = false,
  cadSheetActive = false,
  cadObjectSnap = false,
  cadOrtho = false,
  cadPolarStep,
  calibration,
}) => {
  const sessionDocumentKey = useSessionStore((state) => state.documentKey) ?? '';
  const resolvedDocumentKey = documentKey ?? sessionDocumentKey;
  const workingBytes = useSessionStore((state) => state.workingBytes) ?? null;

  const [inlineEditingTarget, setInlineEditingTarget] = React.useState<{
    pageNumber: number;
    pageId: string;
    sourceIndex: number;
    revisionId: string;
    nativeSpan?: ExistingTextSpan;
    initialText: string;
    mode?: 'edit' | 'widen';
    bounds: {
      left: number;
      top: number;
      width: number;
      height: number;
      fontSize: number;
    };
  } | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const pageRef = React.useRef<HTMLDivElement | null>(null);
  const ocrFocusRef = React.useRef<HTMLDivElement | null>(null);
  const cadLocationRef = React.useRef<HTMLDivElement | null>(null);
  const searchNavigation = useSearchStore((state) => state.navigationRequest);
  const ocrReviewFocus = useOcrReviewStore((state) => state.reviewFocus);
  const ocrDocumentResult = useOcrReviewStore((state) => state.correctedResult);
  const pageOcrResult = ocrDocumentResult?.pages?.find(
    (p) => (p.pageIndex ?? p.pageNumber - 1) === pageNumber - 1,
  );
  const [activeOcrWordTarget, setActiveOcrWordTarget] = React.useState<{
    word: OcrWord;
    currentText: string;
    anchorRect: DOMRect;
  } | null>(null);
  const pageOcrFocus =
    ocrReviewFocus?.pageIndex === pageNumber - 1 && ocrReviewFocus.documentFingerprint === resolvedDocumentKey
      ? ocrReviewFocus
      : null;
  const activeMode = useEditorStore((state) => state.activeMode);
  const placementVersion = useEditorStore((state) => state.annotationPlacementVersion);
  const cloudArcStyle = useEditorStore((state) => state.cloudArcStyle);
  const placementGeneration = useSessionStore(getDocumentSessionGeneration);
  const isActivePage = useSessionStore((state) => state.viewState.currentPage === pageNumber);
  const previewStyle = useAnnotationToolPreferences((state) => (
    isAnnotationType(activeTool) ? state.tools[activeTool]?.defaults?.properties : undefined
  ));
  const linePreviewId = React.useId();
  const cloudPreviewStroke = previewStyle?.borderStyle === 'none' ? 'none' : previewStyle?.borderColor ?? '#3b82f6';
  const cloudPreviewWidth = cloudPreviewStroke === 'none' || cloudPreviewStroke === 'transparent' ? 0 : previewStyle?.borderWidth ?? 2;
  const cloudPreviewDash = previewStyle?.borderStyle === 'dashed' ? '3 2' : previewStyle?.borderStyle === 'dotted' ? '1 1' : undefined;
  const linePreviewColor = previewStyle?.borderColor ?? '#2563eb';
  const linePreviewStart = previewStyle?.lineStartCap ?? 'none';
  const linePreviewEnd = previewStyle?.lineEndCap ?? (activeTool === 'arrow' ? 'arrow' : 'none');
  const linePreviewDash = previewStyle?.borderStyle === 'dotted' ? '1 2'
    : previewStyle?.borderStyle === 'solid' ? undefined
    : '4 4';
  const calloutActiveTool = useCalloutStore((state) => state.activeTool);
  const calloutHasElements = useCalloutStore((state) => state.elements.length > 0);
  const calloutHasPendingOcr = useCalloutStore((state) => Boolean(state.pendingOcrRegion));
  const showCalloutOverlay =
    calloutHasElements ||
    calloutActiveTool === 'ocr-region' ||
    calloutHasPendingOcr ||
    (activeMode !== 'write' && calloutActiveTool !== 'select');
  const annotationMode = cadSheetActive || activeMode === 'annotate' || activeMode === 'draw';
  const matchingProperties = useMatchProperties((state) => state.phase !== 'idle');
  const isSelectTool = activeTool === 'select' || (!annotationMode && activeTool !== 'hand');
  const matrixTool = activeTool as ActiveTool;
  const isHand = activeTool === 'hand';
  const isTextMarkTool = annotationMode && matrixIsTextMark(matrixTool);
  const isNoteTool = annotationMode && matrixIsDualModalityNote(matrixTool);
  const isPlacementOnlyTool = annotationMode && (matrixIsCanvasPlacement(matrixTool) || activeTool === 'squiggly');
  const isInkTool = annotationMode && matrixIsInk(matrixTool);

  const [size, setSize] = React.useState(() => layoutSize ?? { width: 800, height: 1000 });
  const pageIdentity = React.useMemo(
    () => ({ doc, pageNumber, documentKey: resolvedDocumentKey }),
    [doc, pageNumber, resolvedDocumentKey],
  );
  const [viewportBasis, setViewportBasis] = React.useState<{
    identity: typeof pageIdentity; rotation: number | null;
    widthPt?: number; heightPt?: number;
  } | null>(null);
  // A gesture may outlive a render; a new identity also invalidates it when
  // the view switches away and later back to the same document and page.
  const currentPageIdentity = React.useRef(pageIdentity);
  const mountedPage = React.useRef(false);
  React.useLayoutEffect(() => {
    mountedPage.current = true;
    return () => { mountedPage.current = false; };
  }, []);
  React.useLayoutEffect(() => { currentPageIdentity.current = pageIdentity; }, [pageIdentity]);
  const isCurrentPage = () => mountedPage.current && currentPageIdentity.current === pageIdentity;
  const canPlaceAnnotation = () => isCurrentPage()
    && placementGeneration === getDocumentSessionGeneration()
    && placementVersion === useEditorStore.getState().annotationPlacementVersion
    && useAnnotationToolPreferences.getState().storage !== 'loading';
  const viewportReady = viewportBasis?.identity === pageIdentity && viewportBasis.rotation !== null;
  const viewportInvalid = viewportBasis?.identity === pageIdentity && viewportBasis.rotation === null;
  const hasViewportBasis = () => viewportReady && currentPageIdentity.current === pageIdentity;
  const rotation = viewportReady && viewportBasis ? (viewportBasis.rotation ?? 0) : 0;
  const needsViewportBasis = (annotation: PdfAnnotation) =>
    annotation.type === 'highlight' || annotation.type === 'underline' ||
    annotation.type === 'strikeout' || annotation.type === 'squiggly' ||
    annotation.type === 'redaction' || annotation.type === 'stamp';
  const onCreateAnnotation = (annotation: PdfAnnotation) => {
    if (!canPlaceAnnotation()) return;
    if (needsViewportBasis(annotation) && !hasViewportBasis()) return;
    const initialized = initializeMarkupDraft(annotation, rotation);
    if (initialized.type === 'redaction') {
      const owner = captureDocumentMutationOwner();
      const rect = annotationRectToPdfRect(initialized.rect);
      const committed = createAnnotation(initialized);
      void Promise.resolve(committed).then((placed) => {
        if (placed !== false && isDocumentSessionOwnerCurrent(owner)) {
          addRedactionRegion(pageNumber, rect, 'Marked via Redact tool', { sourceAnnotationId: initialized.id });
        }
      });
      return;
    }
    void createAnnotation(initialized);
  };
  const onCreateManyAnnotations = (annotations: PdfAnnotation[]) => {
    if (!canPlaceAnnotation()) return;
    if (annotations.some(needsViewportBasis) && !hasViewportBasis()) return;
    void createManyAnnotations(annotations.map((annotation) => initializeMarkupDraft(annotation, rotation)));
  };
  const [textLayer, setTextLayer] = React.useState<{
    identity: typeof pageIdentity; scale: number; items: TextLayerItem[];
  } | null>(null);
  const textItems = textLayer?.identity === pageIdentity && textLayer.scale === scale ? textLayer.items : [];
  const [draftRects, setDraftRects] = React.useState<Record<string, Rect>>({});
  const [groupDraftData,setGroupDraftData] = React.useState<Record<string,AnnotationData>>({});
  const [draftAnchors, setDraftAnchors] = React.useState<Record<string, Point2D | null>>({});
  const [draftKnees, setDraftKnees] = React.useState<Record<string, Point2D | null>>({});
  const [draftLinePoints, setDraftLinePoints] = React.useState<Record<string, number[]>>({});
  const [draftVertices, setDraftVertices] = React.useState<
    Record<string, { rect: Rect; points: number[]; coordinateSpace: 'page' | 'rect-local' }>
  >({});
  const [vertexSnapResult, setVertexSnapResult] = React.useState<SnapResult | null>(null);
  const [editingState, setEditingState] = React.useState<{
    identity: typeof pageIdentity; id: string; value: string;
  } | null>(null);
  const editingRef = React.useRef<typeof editingState>(null);
  const activeEdit = editingState?.identity === pageIdentity ? editingState : null;
  React.useLayoutEffect(() => () => { editingRef.current = null; }, [pageIdentity]);
  const [marquee, setMarquee] = React.useState<Rect | null>(null);
  const [shapeDraft, setShapeDraft] = React.useState<Rect | null>(null);
  const [selectionState, setTextSelectionDraft] = React.useState<{
    identity: typeof pageIdentity; draft: TextSelectionDraft;
  } | null>(null);
  const textSelectionDraft = selectionState?.identity === pageIdentity ? selectionState.draft : null;
  const transformRef = React.useRef<TransformState>(null);
  const anchorDragRef = React.useRef<AnchorDragState>(null);
  const pendingCalloutLeaders = React.useRef(new Map<string, object>());
  const draftRectsRef = React.useRef<Record<string, Rect>>({});
  const draftAnchorsRef = React.useRef<Record<string, Point2D | null>>({});
  const draftKneesRef = React.useRef<Record<string, Point2D | null>>({});
  const draftLinePointsRef = React.useRef<Record<string, number[]>>({});
  const draftVerticesRef = React.useRef<
    Record<string, { rect: Rect; points: number[]; coordinateSpace: 'page' | 'rect-local' }>
  >({});
  const updateDraftVertices = (
    update: (
      state: Record<string, { rect: Rect; points: number[]; coordinateSpace: 'page' | 'rect-local' }>,
    ) => Record<string, { rect: Rect; points: number[]; coordinateSpace: 'page' | 'rect-local' }>,
  ) => {
    const next = update(draftVerticesRef.current);
    draftVerticesRef.current = next;
    setDraftVertices(next);
  };

  // A page can be replaced or unmounted while a window-level gesture is in
  // progress. Only one gesture may own these listeners; cancelling never
  // invokes the completion callback.
  const cancelGestureRef = React.useRef<(() => void) | null>(null);
  React.useLayoutEffect(() => () => { cancelGestureRef.current?.(); }, [pageIdentity]);
  React.useLayoutEffect(() => () => { cancelGestureRef.current?.(); }, [activeTool, activeMode, placementVersion, placementGeneration]);
  React.useLayoutEffect(() => {
    if (!isActivePage) cancelGestureRef.current?.();
  }, [isActivePage]);
  React.useLayoutEffect(() => () => { cancelGestureRef.current?.(); }, [scale]);
  const listenForGesture = (
    onMove: (event: MouseEvent | PointerEvent) => void,
    onUp: (event: MouseEvent | PointerEvent) => void,
    onCancel: () => void,
  ) => {
    cancelGestureRef.current?.();
    let finished = false;
    const detach = () => {
      finished = true;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', finish);
      window.removeEventListener('blur', cancel);
      setBodyUserSelect('');
      if (cancelGestureRef.current === cancel) cancelGestureRef.current = null;
    };
    const cancel = () => { detach(); onCancel(); };
    let lastX = -1;
    let lastY = -1;
    const move = (event: MouseEvent | PointerEvent) => {
      if (finished) return;
      if (currentPageIdentity.current !== pageIdentity || (event.buttons & 1) === 0) { cancel(); return; }
      if (event.clientX === lastX && event.clientY === lastY) return;
      lastX = event.clientX;
      lastY = event.clientY;
      onMove(event);
    };
    const finish = (event: MouseEvent | PointerEvent) => {
      if (finished) return;
      if (event.button !== 0) return;
      if (currentPageIdentity.current !== pageIdentity) { cancel(); return; }
      detach();
      onUp(event);
    };
    cancelGestureRef.current = cancel;
    setBodyUserSelect('none');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', finish);
    window.addEventListener('blur', cancel);
  };

  const isRapidScrolling = useIsRapidScrolling();
  const { size: renderSize, isPlaceholderActive, isCurrentScalePainted, ocrViewport } = usePageRenderer({
    doc,
    documentKey: resolvedDocumentKey,
    pageNumber,
    scale,
    canvasRef,
    isRapidScrolling,
  });
  const nativePreviews = useNativeAppearancePreviews(doc, pageAnnotations);
  const nativeTextItems = useNativeTextHitItems(doc, workingBytes, resolvedDocumentKey, existingTextPageId,
    pageNumber, scale, (isSelectTool || !!selectedNativeSpan) && !isPlaceholderActive && !isRapidScrolling);
  const editingTextItems: readonly TextLayerItem[] = isSelectTool ? [...primaryNativeHitItems(nativeTextItems, selectedNativeSpan?.id), ...textItems] : textItems;
  const selectionTarget = (item: TextLayerItem, event: { clientX: number; clientY: number; altKey?: boolean }): TextLayerItem | undefined => {
    const rect = pageRef.current?.getBoundingClientRect();
    if (!rect) return item.nativeSpan ? undefined : item;
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    const native = pickNativeTextHit(nativeTextItems, x, y, event.altKey);
    if (native) return native;
    // Never re-admit a rejected native polygon through its rectangular DOM hit box.
    return item.nativeSpan ? undefined : item;
  };
  const isSelectedTextItem = (item: TextLayerItem) => selectedNativeSpan
    ? item.nativeSpan?.id === selectedNativeSpan.id
    : !item.nativeSpan && selectedExistingTextSourceIndex === item.sourceIndex;
  const currentInlineTarget = inlineEditingTarget?.revisionId === resolvedDocumentKey &&
    inlineEditingTarget.pageId === existingTextPageId &&
    (selectedNativeSpan ? inlineEditingTarget.nativeSpan?.id === selectedNativeSpan.id :
      !inlineEditingTarget.nativeSpan && inlineEditingTarget.sourceIndex === selectedExistingTextSourceIndex)
    ? inlineEditingTarget : null;
  // The active tool controls hit testing, not ownership of an already selected
  // source. Retain the exact native item for frame actions while Pan is active.
  const selectedTextItem = (selectedNativeSpan ? nativeTextItems : editingTextItems).find(isSelectedTextItem) ?? null;

  React.useEffect(() => {
    const controller = new AbortController();

    const render = async () => {
      let page: Awaited<ReturnType<PDFDocumentProxy['getPage']>>;
      try {
        page = await doc.getPage(pageNumber);
        if (controller.signal.aborted) return;
        const viewport = page.getViewport({ scale });
        setSize({ width: viewport.width, height: viewport.height });
        const rawRotation = viewport.rotation === undefined ? 0 : viewport.rotation;
        const viewportRotation = ((rawRotation % 360) + 360) % 360;
        if (Number.isFinite(rawRotation) && [0, 90, 180, 270].includes(viewportRotation)) {
          setViewportBasis({ identity: pageIdentity, rotation: viewportRotation, widthPt:viewport.width/scale, heightPt:viewport.height/scale });
        } else {
          setViewportBasis({ identity: pageIdentity, rotation: null });
        }
      } catch {
        if (!controller.signal.aborted) setViewportBasis({ identity: pageIdentity, rotation: null });
        return;
      }

      try {
        const items = await PdfRendererAdapter.getPageTextItems(page, scale, controller.signal);
        if (!controller.signal.aborted) setTextLayer({ identity: pageIdentity, scale, items });
      } catch (err) {
        if (!isOperationCancelledError(err) && !controller.signal.aborted) {
          setTextLayer({ identity: pageIdentity, scale, items: [] });
        }
      }
    };

    void render();

    return () => controller.abort();
  }, [doc, resolvedDocumentKey, pageNumber, scale, pageIdentity]);

  // Mouseup can follow mousemove before React commits an effect. Keep the
  // authoritative gesture state synchronous so fast drags cannot lose edits.
  const updateDraftRects = (update: (state: Record<string, Rect>) => Record<string, Rect>) => {
    const next = update(draftRectsRef.current);
    draftRectsRef.current = next;
    setDraftRects(next);
  };
  const updateDraftAnchors = (update: (state: Record<string, Point2D | null>) => Record<string, Point2D | null>) => {
    const next = update(draftAnchorsRef.current);
    draftAnchorsRef.current = next;
    setDraftAnchors(next);
  };
  const updateDraftKnees = (update: (state: Record<string, Point2D | null>) => Record<string, Point2D | null>) => {
    const next = update(draftKneesRef.current);
    draftKneesRef.current = next;
    setDraftKnees(next);
  };
  const updateDraftLinePoints = (update: (state: Record<string, number[]>) => Record<string, number[]>) => {
    const next = update(draftLinePointsRef.current);
    draftLinePointsRef.current = next;
    setDraftLinePoints(next);
  };

  React.useEffect(() => {
    if (searchNavigation?.pageNumber !== pageNumber || !onRevealSearchHit) return;
    // Wait for the requested highlight to mount within its virtualized page.
    const frame = requestAnimationFrame(() => onRevealSearchHit(searchNavigation));
    return () => cancelAnimationFrame(frame);
  }, [searchNavigation, onRevealSearchHit, pageNumber]);

  React.useEffect(() => {
    if (!pageOcrFocus || !onRevealOcrFocus) return;
    const frame = requestAnimationFrame(() => {
      if (ocrFocusRef.current) onRevealOcrFocus(pageOcrFocus, ocrFocusRef.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [pageOcrFocus, onRevealOcrFocus]);

  React.useEffect(() => {
    if (!cadLocation || !viewportReady || !onRevealCadLocation) return;
    const frame = requestAnimationFrame(() => {
      if (cadLocationRef.current) onRevealCadLocation(cadLocation, cadLocationRef.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [cadLocation, viewportReady, onRevealCadLocation]);

  const pageWidth = (renderSize?.width || size.width) / scale;
  const pageHeight = (renderSize?.height || size.height) / scale;

  const annotationRectToPdfRect = (rect: Rect) => {
    if (ocrViewport) {
      return viewportSelectionToPdfRect(ocrViewport, {
        x: rect.x * scale,
        y: rect.y * scale,
        width: rect.width * scale,
        height: rect.height * scale,
      });
    }
    return {
      x: rect.x,
      y: Math.max(0, pageHeight - rect.y - rect.height),
      width: rect.width,
      height: rect.height,
    };
  };

  const onCommitAnnotation = (id: string, patch: Partial<PdfAnnotation>) => {
    const receipt = commitAnnotation(id, patch);
    if (patch.rect) {
      const target = pageAnnotations.find((item) => item.id === id);
      if (target?.type === 'redaction') {
        updateRegionByAnnotationId(id, annotationRectToPdfRect(patch.rect));
      }
    }
    return receipt;
  };

  const onCommitManyAnnotations = (updates: Array<{ id: string; data: Partial<PdfAnnotation> }>) => {
    commitManyAnnotations(updates);
    for (const update of updates) {
      if (update.data.rect) {
        const target = pageAnnotations.find((item) => item.id === update.id);
        if (target?.type === 'redaction') {
          updateRegionByAnnotationId(update.id, annotationRectToPdfRect(update.data.rect));
        }
      }
    }
  };

  const pageOcrFocusRect = React.useMemo(() => {
    if (!pageOcrFocus) return null;
    if (ocrViewport && typeof ocrViewport.convertToViewportRectangle === 'function') {
      return pdfRectToViewportSelection(ocrViewport, pageOcrFocus.bbox);
    }
    return {
      x: pageOcrFocus.bbox.x * scale,
      y: (pageHeight - pageOcrFocus.bbox.y - pageOcrFocus.bbox.height) * scale,
      width: Math.max(2, pageOcrFocus.bbox.width * scale),
      height: Math.max(2, pageOcrFocus.bbox.height * scale),
    };
  }, [pageOcrFocus, ocrViewport, pageHeight, scale]);

  const clampRect = React.useCallback(
    (rect: Rect): Rect => {
      const width = Math.max(8, Math.min(rect.width, pageWidth));
      const height = Math.max(8, Math.min(rect.height, pageHeight));
      const x = Math.max(0, Math.min(rect.x, pageWidth - width));
      const y = Math.max(0, Math.min(rect.y, pageHeight - height));

      return { x, y, width, height };
    },
    [pageHeight, pageWidth],
  );

  const clearTextSelectionDraft = React.useCallback(() => {
    setTextSelectionDraft(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // Ignore browser selection API edge cases.
    }
  }, []);

  const commitTextEdit = (
    annotation: PdfAnnotation,
    value: string,
    edit: typeof activeEdit,
    stylePatch?: Record<string, unknown>,
  ) => {
    if (!isCurrentPage() || !edit || editingRef.current !== edit || edit.id !== annotation.id) return;
    editingRef.current = null;
    setEditingState(null);
    // Opening an editor, Esc, or clicking away without a change must not
    // auto-size the annotation or issue a native edit that blocks page moves.
    const normalized = (text: string) => text.replace(/\r\n?/g, '\n');
    if (normalized(value) === normalized(edit.value) && !Object.keys(stylePatch ?? {}).length) return;
    // An imported native /RC remains geometry-bound after the first user
    // text edit. Its MUTATED_USER_EDIT state must not make it eligible for
    // HTML auto-sizing on a later refresh/edit confirmation.
    const hasNativeRichTextRoot = annotation.data.nativeInterop?.richText === true;
    const currentRect = draftRectsRef.current[annotation.id];
    const effectiveFontSize = typeof stylePatch?.fontSize === 'number' ? stylePatch.fontSize : readFontSize(annotation);
    const calloutRuns = annotation.type === 'callout' && !hasNativeRichTextRoot
      ? normalizeCalloutTextRuns(
          stylePatch && Object.hasOwn(stylePatch, 'calloutTextRuns') ? stylePatch.calloutTextRuns : annotation.data.calloutTextRuns,
          value,
        ) : undefined;
    const nextRect =
      !hasNativeRichTextRoot && annotation.data.autoSize !== false && isTextLike(annotation.type)
        ? autoSizeRectForText(
            value,
            effectiveFontSize,
            currentRect ?? annotation.rect,
            calloutRuns,
          )
        : currentRect ?? annotation.rect;

    const nextData: Record<string, unknown> = {
      ...annotation.data,
      ...stylePatch,
      text: value,
    };
    if (annotation.type === 'callout') {
      if (calloutRuns) nextData.calloutTextRuns = calloutRuns;
      else delete nextData.calloutTextRuns;
    }

    if (hasNativeRichTextRoot && value !== (annotation.data.text ?? '')) {
      nextData.nativeInterop = {
        fidelityClass: 'MUTATED_USER_EDIT',
        reason: 'USER_EDITED',
        richText: true,
      };
    }

    onCommitAnnotation(annotation.id, {
      rect: nextRect,
      data: nextData,
    });
  };

  const startTransform = (
    event: React.PointerEvent<HTMLDivElement>,
    annotation: PdfAnnotation,
    mode: 'move' | 'resize' | 'move-all',
  ) => {
    if (matchPropertiesActive()) { event.preventDefault(); event.stopPropagation(); return; }
    // Nodes emit both selection and transform start on pointer-down.
    if ((mode === 'move' || mode === 'move-all') && (event.ctrlKey || event.metaKey || event.shiftKey
      || useEditorStore.getState().annotationMultiSelect)) return;
    if (pendingCalloutLeaders.current.has(annotation.id) || annotation.data.locked === true || (mode === 'resize' && annotation.data.nativeCalloutResizeReadOnly
      && !(selectedAnnotationIds.length>1&&supportsNativeFreeTextGroupScale(annotation)))) return;
    cancelGestureRef.current?.();

    event.preventDefault();
    event.stopPropagation();
    clearTextSelectionDraft();

    const selectedSet=new Set(selectedAnnotationIds);
    const pageById=new Map(pageAnnotations.map(item=>[item.id,item]));
    const selectedOnPage = pageAnnotations
      .filter((item) => selectedSet.has(item.id) && item.data.locked !== true
        && (mode!=='resize'||supportsNativeFreeTextGroupScale(item)||(!item.data.nativeCalloutResizeReadOnly&&!item.data.nativeCalloutLeaderReadOnly)))
      .map((item) => item.id);

    const ids =
      selectedOnPage.includes(annotation.id) && selectedOnPage.length > 1
        ? selectedOnPage
        : [annotation.id];

    const gestureMembers=ids.flatMap(id=>{const item=pageById.get(id);return item?[item]:[];});
    if (ids.length <= 1 && !selectedSet.has(annotation.id)) {
      onSetSingleSelection(annotation.id);
    }

    const startRects: Record<string, Rect> = {};
    const startAnchors: Record<string, Point2D | null> = {};
    const startKnees: Record<string, Point2D | null> = {};
    const startPoints: Record<string, number[] | null> = {};

    ids.forEach((id) => {
      const item = pageById.get(id);
      if (!item) return;
      startRects[id] = draftRectsRef.current[id] ?? item.rect;
      startAnchors[id] = readAnchor(item, draftAnchorsRef.current[id] ?? null);
      startKnees[id] = readKnee(
        item,
        draftKneesRef.current[id],
        startAnchors[id],
        startRects[id],
      );
      startPoints[id] = readPoints(item, draftLinePointsRef.current[id] ?? null);
    });

    transformRef.current = {
      ids,
      targetId: annotation.id,
      mode,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startRects,
      startAnchors,
      startKnees,
      startPoints,
      pageWidth: size.width / scale,
      pageHeight: size.height / scale,
    };

    let moved = false;
    const onMove = (moveEvent: MouseEvent | PointerEvent) => {
      const current = transformRef.current;
      if (!current) return;
      // Pointer and mouse events may round coordinates differently. A click
      // must not dirty native geometry or regenerate its appearance.
      if (!moved && Math.hypot(moveEvent.clientX - current.startClientX, moveEvent.clientY - current.startClientY) < 1) return;
      moved = true;

      let dx = (moveEvent.clientX - current.startClientX) / scale;
      let dy = (moveEvent.clientY - current.startClientY) / scale;
      if (moveEvent.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) {
          dy = 0;
        } else {
          dx = 0;
        }
      }

      if (current.mode === 'move' || current.mode === 'move-all') {
        const nextRects: Record<string, Rect> = {};
        const nextAnchors: Record<string, Point2D | null> = {};
        const nextKnees: Record<string, Point2D | null> = {};

        const moveAnchor = current.mode === 'move-all' || current.ids.length > 1;
        const rigidGroup = current.ids.length > 1;
        if (rigidGroup) {
          const members = current.ids.map(id=>({rect:current.startRects[id],
            data:pageById.get(id)?.data}));
          const displacement = boundGroupTranslation(members,dx,dy,current.pageWidth,current.pageHeight);
          dx=displacement.x;dy=displacement.y;
        }

        current.ids.forEach((id) => {
          const baseRect = current.startRects[id];
          const translated = { ...baseRect,x:baseRect.x+dx,y:baseRect.y+dy };
          const nextRect = rigidGroup ? translated : clampRect(translated);
          nextRects[id] = nextRect;

          const anchor = current.startAnchors[id];
          const item = pageById.get(id);
          const isCallout = item?.type === 'callout';

          if (anchor && isCallout && !moveAnchor) {
            // Text box move for a callout: arrow pointer remains anchored to the drawing, leader line stretches!
            nextAnchors[id] = anchor;
            nextKnees[id] = current.startKnees[id];
          } else if (anchor) {
            nextAnchors[id] = {
              x: rigidGroup ? anchor.x+dx : clamp(anchor.x + dx, 0, current.pageWidth),
              y: rigidGroup ? anchor.y+dy : clamp(anchor.y + dy, 0, current.pageHeight),
            };

            const knee = current.startKnees[id];
            nextKnees[id] = knee
              ? {
                  x: rigidGroup ? knee.x+dx : clamp(knee.x + dx, 0, current.pageWidth),
                  y: rigidGroup ? knee.y+dy : clamp(knee.y + dy, 0, current.pageHeight),
                }
              : null;
          } else {
            nextAnchors[id] = null;
            nextKnees[id] = null;
          }
        });

        if (rigidGroup) {
          const data:Record<string,AnnotationData>={};
          for(const item of gestureMembers)if(item.type==='callout'){
            data[item.id]=translateCalloutLeaderData(item.data,dx,dy);
          }
          setGroupDraftData(data);
        }
        updateDraftRects((state) => ({ ...state, ...nextRects }));
        updateDraftAnchors((state) => ({ ...state, ...nextAnchors }));
        updateDraftKnees((state) => ({ ...state, ...nextKnees }));
      } else if (current.ids.length > 1) {
        const members=gestureMembers;
        const group=annotationGroupBounds(members);
        const updates=planAnnotationGroupResize(members,Math.max(0.0001,(group.width+dx)/group.width),Math.max(0.0001,(group.height+dy)/group.height));
        const rects:Record<string,Rect>={...current.startRects};
        const data:Record<string,AnnotationData>={};
        for(const update of updates){
          if(update.data.rect)rects[update.id]=update.data.rect;
          if(update.data.data)data[update.id]=update.data.data;
        }
        updateDraftRects(state=>({...state,...rects}));
        setGroupDraftData(data);
      } else {
        const baseRect = current.startRects[current.targetId];
        const target = pageById.get(current.targetId);
        if (!target) return;

        const resized = clampRect({
          ...baseRect,
          width: baseRect.width + dx,
          height: baseRect.height + dy,
        });

        const scaled =
          target.type === 'line' || target.type === 'arrow'
            ? resizeLineLikeRect(baseRect, resized, current.startPoints[current.targetId])
            : { rect: resized, points: null };

        if (target.type === 'line' || target.type === 'arrow') {
          const linePoints = scaled.points;
          if (Array.isArray(linePoints)) {
            updateDraftLinePoints((state) => ({
              ...state,
              [current.targetId]: linePoints,
            }));
          }
        }

        updateDraftRects((state) => ({
          ...state,
          [current.targetId]: scaled.rect,
        }));
      }
    };

    const onUp = (upEvent: MouseEvent | PointerEvent) => {
      const gesture = transformRef.current;
      if (gesture && (moved || Math.hypot(upEvent.clientX - gesture.startClientX, upEvent.clientY - gesture.startClientY) >= 1)) onMove(upEvent);
      const current = transformRef.current;
      if (!current) return;

      if (moved && (current.mode === 'move' || current.mode === 'move-all')) {
        const liveRects = draftRectsRef.current;
        const liveAnchors = draftAnchorsRef.current;
        const liveKnees = draftKneesRef.current;
        onCommitManyAnnotations(
          current.ids.map((id) => {
            const item = pageById.get(id);
            const startAnchor = current.startAnchors[id];
            const liveAnchor = liveAnchors[id] ?? startAnchor;
            const startKnee = current.startKnees[id];
            const liveKnee = id in liveKnees ? liveKnees[id] : startKnee;
            const nextRect = liveRects[id] ?? current.startRects[id];
            const rigidData = item && current.ids.length>1 && item.type==='callout'
              ? translateCalloutLeaderData(item.data,nextRect.x-current.startRects[id].x,nextRect.y-current.startRects[id].y)
              : null;
            return {
              id,
              data: {
                rect: nextRect,
                data: {
                  ...(rigidData ?? (item && startAnchor ? calloutPointUpdate(item, {
                    ...(liveAnchor && { anchor: liveAnchor }),
                    ...(liveKnee && { knee: liveKnee }),
                  }) : item?.data)),
                },
              } as Partial<PdfAnnotation>,
            };
          }),
        );
      } else if (moved && current.ids.length > 1) {
        const members=gestureMembers;
        const group=annotationGroupBounds(members);
        let dx=(upEvent.clientX-current.startClientX)/scale;
        let dy=(upEvent.clientY-current.startClientY)/scale;
        if(upEvent.shiftKey){if(Math.abs(dx)>Math.abs(dy))dy=0;else dx=0;}
        const {updates,retainedNativeFreeText}=planAnnotationGroupResizeDetailed(
          members,Math.max(0.0001,(group.width+dx)/group.width),Math.max(0.0001,(group.height+dy)/group.height));
        if(updates.length)onCommitManyAnnotations(updates);
        if(retainedNativeFreeText.length)useToastStore.getState().addToast({
          type:'info',title:'Some native text was kept unchanged',
          message:`${retainedNativeFreeText.length} original text item(s) could not be resized without altering their appearance.`,
        });
      } else if (moved) {
        const item = pageAnnotations.find((value) => value.id === current.targetId);
        if (item) {
          const liveRects = draftRectsRef.current;
          const livePoints = draftLinePointsRef.current;
          const nextRect = liveRects[current.targetId] ?? current.startRects[current.targetId];
          const nextPoints = livePoints[current.targetId];
          const patch: Partial<PdfAnnotation> = { rect: nextRect };
          if (
            (item.type === 'line' || item.type === 'arrow') &&
            Array.isArray(nextPoints)
          ) {
            patch.data = { ...item.data, points: nextPoints };
          }
          onCommitAnnotation(current.targetId, patch);
        }
      }

      updateDraftRects((state) => {
        const next = { ...state };
        current.ids.forEach((id) => {
          delete next[id];
        });
        return next;
      });
      updateDraftAnchors((state) => {
        const next = { ...state };
        current.ids.forEach((id) => {
          delete next[id];
        });
        return next;
      });
      updateDraftKnees((state) => {
        const next = { ...state };
        current.ids.forEach((id) => {
          delete next[id];
        });
        return next;
      });
      updateDraftLinePoints((state) => {
        const next = { ...state };
        current.ids.forEach((id) => {
          delete next[id];
        });
        return next;
      });

      setGroupDraftData({});
      transformRef.current = null;
    };

    listenForGesture(onMove, onUp, () => {
      setGroupDraftData({});
      transformRef.current = null;
      updateDraftRects(() => ({}));
      updateDraftAnchors(() => ({}));
      updateDraftKnees(() => ({}));
      updateDraftLinePoints(() => ({}));
    });
  };

  const kneeDragRef = React.useRef<{
    id: string;
    startClientX: number;
    startClientY: number;
    startKnee: Point2D;
    anchor: Point2D;
    rect: Rect;
    pageWidth: number;
    pageHeight: number;
  } | null>(null);

  // Do not present the old imported /AP between pointer-up and the
  // annotation journal's publication. The draft is visual only, never a
  // source of Save authorization. On rejection, release it to show the
  // unchanged committed annotation.
  const finishCalloutLeader = (
    item: PdfAnnotation, patch: Parameters<typeof calloutPointUpdate>[1], clearDraft: () => void,
  ) => {
    const handle = {};
    pendingCalloutLeaders.current.set(item.id, handle);
    const finish = () => {
      if (pendingCalloutLeaders.current.get(item.id) !== handle) return;
      pendingCalloutLeaders.current.delete(item.id);
      clearDraft();
    };
    const receipt = onCommitAnnotation(item.id, { data: calloutPointUpdate(item, patch) });
    if (receipt) void receipt.then(finish, finish);
    else finish();
  };

  const startAnchorDrag = (
    event: React.PointerEvent<SVGCircleElement>,
    annotation: PdfAnnotation,
  ) => {
    if (annotation.data.locked === true || pendingCalloutLeaders.current.has(annotation.id)) return;
    cancelGestureRef.current?.();

    const anchor = readAnchor(annotation, draftAnchorsRef.current[annotation.id] ?? null);
    if (!anchor) return;
    event.preventDefault();
    event.stopPropagation();
    clearTextSelectionDraft();
    onSetSingleSelection(annotation.id);

    anchorDragRef.current = {
      id: annotation.id,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startAnchor: anchor,
      pageWidth,
      pageHeight,
    };

    let moved = false;
    const onMove = (moveEvent: MouseEvent | PointerEvent) => {
      const current = anchorDragRef.current;
      if (!current) return;
      if (!moved && Math.hypot(moveEvent.clientX - current.startClientX, moveEvent.clientY - current.startClientY) < 1) return;
      moved = true;

      const screenDx = (moveEvent.clientX - current.startClientX) / scale;
      const screenDy = (moveEvent.clientY - current.startClientY) / scale;
      const radians = (annotation.data.rotation ?? 0) * Math.PI / 180;
      let dx = screenDx * Math.cos(radians) + screenDy * Math.sin(radians);
      let dy = -screenDx * Math.sin(radians) + screenDy * Math.cos(radians);
      if (moveEvent.shiftKey) {
        const dist = Math.hypot(dx, dy);
        if (dist > 2) {
          const rawAngle = Math.atan2(dy, dx);
          const snappedAngle = Math.round(rawAngle / (Math.PI / 4)) * (Math.PI / 4);
          dx = dist * Math.cos(snappedAngle);
          dy = dist * Math.sin(snappedAngle);
        }
      }
      const nextAnchor = annotation.data.rotation
        ? { x: current.startAnchor.x + dx, y: current.startAnchor.y + dy }
        : { x: clamp(current.startAnchor.x + dx, 0, current.pageWidth), y: clamp(current.startAnchor.y + dy, 0, current.pageHeight) };

      updateDraftAnchors((state) => ({
        ...state,
        [current.id]: nextAnchor,
      }));
    };

    const onUp = (upEvent: MouseEvent | PointerEvent) => {
      const gesture = anchorDragRef.current;
      if (gesture && (moved || Math.hypot(upEvent.clientX - gesture.startClientX, upEvent.clientY - gesture.startClientY) >= 1)) onMove(upEvent);
      const current = anchorDragRef.current;
      if (!current) return;

      const item = pageAnnotations.find((value) => value.id === current.id);
      anchorDragRef.current = null;
      const clearDraft = () => updateDraftAnchors((state) => {
        const next = { ...state };
        delete next[current.id];
        return next;
      });
      if (item && moved) {
        finishCalloutLeader(item, { anchor: draftAnchorsRef.current[current.id] ?? current.startAnchor }, clearDraft);
      } else clearDraft();
    };

    listenForGesture(onMove, onUp, () => {
      anchorDragRef.current = null;
      updateDraftAnchors((state) => {
        const next = { ...state };
        delete next[annotation.id];
        return next;
      });
    });
  };

  const startKneeDrag = (
    event: React.PointerEvent<SVGElement>,
    annotation: PdfAnnotation,
    knee: Point2D,
  ) => {
    if (annotation.data.locked === true || pendingCalloutLeaders.current.has(annotation.id)) return;
    cancelGestureRef.current?.();

    const anchor = readAnchor(annotation, draftAnchorsRef.current[annotation.id] ?? null);
    if (!anchor) return;
    const rect = draftRectsRef.current[annotation.id] ?? annotation.rect;
    event.preventDefault();
    event.stopPropagation();
    clearTextSelectionDraft();
    onSetSingleSelection(annotation.id);

    kneeDragRef.current = {
      id: annotation.id,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startKnee: knee,
      anchor,
      rect,
      pageWidth,
      pageHeight,
    };

    let moved = false;
    const onMove = (moveEvent: MouseEvent | PointerEvent) => {
      const current = kneeDragRef.current;
      if (!current) return;
      if (!moved && Math.hypot(moveEvent.clientX - current.startClientX, moveEvent.clientY - current.startClientY) < 1) return;
      moved = true;

      const screenDx = (moveEvent.clientX - current.startClientX) / scale;
      const screenDy = (moveEvent.clientY - current.startClientY) / scale;
      const radians = ((annotation.data.rotation ?? 0) * Math.PI) / 180;
      const dx = screenDx * Math.cos(radians) + screenDy * Math.sin(radians);
      const dy = -screenDx * Math.sin(radians) + screenDy * Math.cos(radians);

      let nextKnee: Point2D = {
        x: clamp(current.startKnee.x + dx, 0, current.pageWidth),
        y: clamp(current.startKnee.y + dy, 0, current.pageHeight),
      };

      if (moveEvent.shiftKey) {
        const nearest = findNearestEdge(nextKnee, current.rect);
        nextKnee = snapKneeToOrtho(nextKnee, nearest.point, current.anchor, nearest.side, 24);
      }

      updateDraftKnees((state) => ({
        ...state,
        [current.id]: nextKnee,
      }));
    };

    const onUp = (upEvent: MouseEvent | PointerEvent) => {
      const gesture = kneeDragRef.current;
      if (gesture && (moved || Math.hypot(upEvent.clientX - gesture.startClientX, upEvent.clientY - gesture.startClientY) >= 1)) onMove(upEvent);
      const current = kneeDragRef.current;
      if (!current) return;

      const item = pageAnnotations.find((value) => value.id === current.id);
      kneeDragRef.current = null;
      const clearDraft = () => updateDraftKnees((state) => {
        const next = { ...state };
        delete next[current.id];
        return next;
      });
      if (item && moved) {
        const committedKnee = draftKneesRef.current[current.id] ?? current.startKnee;
        finishCalloutLeader(item, { knee: committedKnee, leaderStyle: 'elbow' }, clearDraft);
      } else clearDraft();
    };

    listenForGesture(onMove, onUp, () => {
      kneeDragRef.current = null;
      updateDraftKnees((state) => {
        const next = { ...state };
        delete next[annotation.id];
        return next;
      });
    });
  };

  const startVertexDrag = (
    event: React.PointerEvent<SVGElement>,
    annotation: PdfAnnotation,
    vertexIndex: number,
  ) => {
    if (annotation.data.locked === true) return;
    const verts = getAnnotationPageVertices(annotation);
    if (vertexIndex < 0 || vertexIndex >= verts.length) return;
    cancelGestureRef.current?.();

    event.preventDefault();
    event.stopPropagation();
    clearTextSelectionDraft();
    onSetSingleSelection(annotation.id);

    const anchorRefPt =
      vertexIndex > 0
        ? verts[vertexIndex - 1]
        : verts[vertexIndex + 1] ?? verts[vertexIndex];
    const startPt = verts[vertexIndex];
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const snapPool = cadObjectSnap ? collectPageSnapPoints(
      pageAnnotations.filter((item) => item.id !== annotation.id),
      pageNumber,
    ) : [];

    let moved = false;

    const resolveTargetPoint = (moveEvent: MouseEvent | PointerEvent): Point2D => {
      const dx = (moveEvent.clientX - startClientX) / scale;
      const dy = (moveEvent.clientY - startClientY) / scale;
      const rawPt: Point2D = {
        x: clamp(startPt.x + dx, 0, pageWidth),
        y: clamp(startPt.y + dy, 0, pageHeight),
      };
      const resolved = resolveLineEndpoint(
        anchorRefPt,
        rawPt,
        snapPool,
        moveEvent.shiftKey,
        {
          gridMode: cadGridMode,
          gridSpacing: cadGridSpacing,
          isoplane: cadIsoplane,
          snapEnabled: cadGridSnap,
          ortho: cadOrtho,
          polarStepDeg: cadPolarStep,
        },
      );
      setVertexSnapResult(resolved.snapResult);
      return {
        x: clamp(resolved.point.x, 0, pageWidth),
        y: clamp(resolved.point.y, 0, pageHeight),
      };
    };

    const onMove = (moveEvent: MouseEvent | PointerEvent) => {
      if (!moved && Math.hypot(moveEvent.clientX - startClientX, moveEvent.clientY - startClientY) < 1) {
        return;
      }
      moved = true;
      const targetPt = resolveTargetPoint(moveEvent);
      const patch = moveAnnotationVertex(annotation, vertexIndex, targetPt);
      if (!patch) return;
      updateDraftVertices((state) => ({
        ...state,
        [annotation.id]: patch,
      }));
    };

    const onUp = (upEvent: MouseEvent | PointerEvent) => {
      if (moved || Math.hypot(upEvent.clientX - startClientX, upEvent.clientY - startClientY) >= 1) {
        onMove(upEvent);
      }
      const latest = draftVerticesRef.current[annotation.id];
      if (moved && latest) {
        onCommitAnnotation(annotation.id, {
          rect: latest.rect,
          data: {
            ...annotation.data,
            points: latest.points,
            coordinateSpace: latest.coordinateSpace,
          },
        });
      }
      updateDraftVertices((state) => {
        const next = { ...state };
        delete next[annotation.id];
        return next;
      });
      setVertexSnapResult(null);
    };

    listenForGesture(onMove, onUp, () => {
      updateDraftVertices((state) => {
        const next = { ...state };
        delete next[annotation.id];
        return next;
      });
      setVertexSnapResult(null);
    });
  };

  const handleTextSelectionMouseUp = (event: Pick<MouseEvent, 'button'>) => {
    if (matchPropertiesActive() || event.button !== 0 || !canPlaceAnnotation()) return;
    if (!(isSelectTool || isTextMarkTool || isNoteTool) || !pageRef.current) return;
    if (isTextMarkTool && !hasViewportBasis()) return;

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      setTextSelectionDraft(null);
      return;
    }

    const text = selection.toString().trim();
    if (!text) {
      setTextSelectionDraft(null);
      return;
    }

    const pageEl = pageRef.current;
    const range = selection.getRangeAt(0);

    // Selection offsets must be projected inside the PDF.js source span;
    // intersecting a whole span cannot authorize its unselected neighboring words.
    const rects = mergeAdjacentLineRects(
      selectedMarkupTextRects(range, pageEl, scale),
    );

    if (rects.length === 0) {
      setTextSelectionDraft(null);
      return;
    }

    const draft = {
      text,
      rects,
      unionRect: unionRects(rects),
    };

    if (isTextMarkTool || isNoteTool) {
      onActivate();
      if (matrixIsTextMark(matrixTool)) {
        const items = draft.rects.map((rect) => buildTextMarkupAnnotation(matrixTool, pageNumber, rect));
        onCreateManyAnnotations(items);
      } else if (activeTool === 'comment' || activeTool === 'sticky-note') {
        const item = buildStickyNoteFromSelection(
          pageNumber,
          draft.unionRect,
          draft.text,
          pageWidth,
          pageHeight,
        );
        onCreateAnnotation(item);
      } else if (activeTool === 'callout') {
        const item = buildCalloutFromSelection(
          pageNumber,
          draft.unionRect,
          draft.text,
          pageWidth,
          pageHeight,
        );
        onCreateAnnotation(item);
      }

      clearTextSelectionDraft();
    } else {
      setTextSelectionDraft({ identity: pageIdentity, draft });
    }
  };

  const createHighlightsFromSelection = () => {
    if (!textSelectionDraft || !isCurrentPage()) return;
    const items = textSelectionDraft.rects.map((rect) =>
      buildTextMarkupAnnotation('highlight', pageNumber, rect),
    );
    onCreateManyAnnotations(items);
    clearTextSelectionDraft();
  };

  const createUnderlineFromSelection = () => {
    if (!textSelectionDraft || !isCurrentPage()) return;
    const items = textSelectionDraft.rects.map((rect) =>
      buildTextMarkupAnnotation('underline', pageNumber, rect),
    );
    onCreateManyAnnotations(items);
    clearTextSelectionDraft();
  };

  const createStrikeoutFromSelection = () => {
    if (!textSelectionDraft || !isCurrentPage()) return;
    const items = textSelectionDraft.rects.map((rect) =>
      buildTextMarkupAnnotation('strikeout', pageNumber, rect),
    );
    onCreateManyAnnotations(items);
    clearTextSelectionDraft();
  };

  const createSquigglyFromSelection = () => {
    if (!textSelectionDraft || !isCurrentPage()) return;
    const items = textSelectionDraft.rects.map((rect) =>
      buildTextMarkupAnnotation('squiggly', pageNumber, rect),
    );
    onCreateManyAnnotations(items);
    clearTextSelectionDraft();
  };

  const createNoteFromSelection = (type: 'sticky-note' | 'comment' | 'callout' = 'sticky-note') => {
    if (!textSelectionDraft || !isCurrentPage()) return;
    if (type === 'callout') {
      const item = buildCalloutFromSelection(
        pageNumber,
        textSelectionDraft.unionRect,
        textSelectionDraft.text,
        pageWidth,
        pageHeight,
      );
      onCreateAnnotation(item);
    } else {
      const item = buildStickyNoteFromSelection(
        pageNumber,
        textSelectionDraft.unionRect,
        textSelectionDraft.text,
        pageWidth,
        pageHeight,
      );
      onCreateAnnotation(item);
    }
    clearTextSelectionDraft();
  };

  const [inkPaths, setInkPaths] = React.useState<number[][]>([]);
  const currentPathRef = React.useRef<number[]>([]);

  const startMarquee = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (isInkTool) {
      if (!canPlaceAnnotation()) return;
      if (event.target instanceof Element && event.target.closest('[data-annotation-type]')) return;
      cancelGestureRef.current?.();
      onActivate();
      const hostRect = event.currentTarget.getBoundingClientRect();
      const x = (event.clientX - hostRect.left) / scale;
      const y = (event.clientY - hostRect.top) / scale;
      currentPathRef.current = [x, y];

      const appendPoint = (pointerEvent: MouseEvent) => {
        const pointX = (pointerEvent.clientX - hostRect.left) / scale;
        const pointY = (pointerEvent.clientY - hostRect.top) / scale;
        const path = currentPathRef.current;
        const lastX = path[path.length - 2];
        const lastY = path[path.length - 1];
        if (path.length === 2 && Math.hypot((pointX - x) * scale, (pointY - y) * scale) < 1) return;
        if (pointX === lastX && pointY === lastY) return;
        const nextPath = [...path, pointX, pointY];
        currentPathRef.current = nextPath;
        setInkPaths(prev => {
          const newPaths = [...prev];
          newPaths[newPaths.length - 1] = nextPath;
          return newPaths;
        });
      };
      const onMove = (moveEvent: MouseEvent) => {
        if (moveEvent.buttons) appendPoint(moveEvent);
      };

      const onUp = (upEvent: MouseEvent | PointerEvent) => {
        appendPoint(upEvent);
        if (currentPathRef.current.length < 4) {
          setInkPaths([]);
          currentPathRef.current = [];
          return;
        }

        const path = currentPathRef.current;
        const xs = path.filter((_, i) => i % 2 === 0);
        const ys = path.filter((_, i) => i % 2 === 1);
        const minX = Math.min(...xs);
        const minY = Math.min(...ys);
        const rect = {
          x: minX,
          y: minY,
          width: Math.max(...xs) - minX || 4,
          height: Math.max(...ys) - minY || 4,
        };

        const item = buildAnnotation('ink', pageNumber, rect.x, rect.y);
        item.rect = rect;
        item.data.paths = [path];
        onCreateAnnotation(item);

        setInkPaths([]);
        currentPathRef.current = [];
      };

      setInkPaths(prev => [...prev, currentPathRef.current]);
      listenForGesture(onMove, onUp, () => {
        currentPathRef.current = [];
        setInkPaths([]);
      });
      return;
    }

    if (activeTool !== 'select') return;
    if (event.target !== event.currentTarget) return;
    cancelGestureRef.current?.();

    clearTextSelectionDraft();
    const hostRect = event.currentTarget.getBoundingClientRect();
    const startX = (event.clientX - hostRect.left) / scale;
    const startY = (event.clientY - hostRect.top) / scale;
    setMarquee({ x: startX, y: startY, width: 0, height: 0 });
    const marqueeAt = (pointerEvent: MouseEvent): Rect => {
      const x = (pointerEvent.clientX - hostRect.left) / scale;
      const y = (pointerEvent.clientY - hostRect.top) / scale;
      return {
        x: Math.min(startX, x),
        y: Math.min(startY, y),
        width: Math.abs(x - startX),
        height: Math.abs(y - startY),
      };
    };
    const onMove = (moveEvent: MouseEvent) => { setMarquee(marqueeAt(moveEvent)); };

    const onUp = (upEvent: MouseEvent | PointerEvent) => {
      const currentMarquee = marqueeAt(upEvent);
      const hitIds = pageAnnotations
        .filter((annotation) => intersects(annotation.rect, currentMarquee))
        .map((annotation) => annotation.id);

      if (matchPropertiesActive()) {
        handleMatchPropertiesTargets(hitIds);
        setMarquee(null);
        return;
      }
      if (event.altKey) {
        const removed = new Set(hitIds);
        onSetSelection(selectedAnnotationIds.filter(id => !removed.has(id)));
      } else if (event.shiftKey) {
        onSetSelection([...new Set([...selectedAnnotationIds, ...hitIds])]);
      } else if (event.metaKey || event.ctrlKey) {
        const next = new Set(selectedAnnotationIds);
        for (const id of hitIds) { if (next.has(id)) next.delete(id); else next.add(id); }
        onSetSelection([...next]);
      } else if (hitIds.length > 0) {
        onSetSelection(hitIds);
      } else {
        onClearSelection();
        if ((currentMarquee.width > 5 || currentMarquee.height > 5) && existingTextPageId) {
          const hitItem = editingTextItems.find((item) => {
            const itemRect: Rect = {
              x: item.x / scale,
              y: item.y / scale,
              width: item.width / scale,
              height: item.height / scale,
            };
            return intersects(itemRect, currentMarquee);
          });
          if (hitItem && typeof hitItem.sourceIndex === 'number') {
            onSelectExistingText(pageNumber, existingTextPageId, hitItem.sourceIndex, hitItem.nativeSpan);
          }
        }
      }
      setMarquee(null);
    };

    listenForGesture(onMove, onUp, () => { setMarquee(null); });
  };

  /**
   * Drag-to-draw handler for all placement-only tools.
   * Mousedown captures start position → mousemove updates rubber-band preview
   * → mouseup commits the annotation with the final dragged rect.
   * A simple click (no meaningful drag) falls back to the default-sized rect
   * from buildAnnotation so placing by click still works.
   */
  const startShapeDraw = (event: React.MouseEvent<HTMLDivElement>) => {
    // Only the creation hit surface may start a placement gesture.
    if (event.button !== 0 || (!isPlacementOnlyTool && !isNoteTool) || !canPlaceAnnotation()) return;
    const isTextTarget = event.target instanceof Element && !!event.target.closest('[data-text-item]');
    if (event.target !== event.currentTarget && !((isNoteTool || activeTool === 'squiggly') && isTextTarget)) return;
    cancelGestureRef.current?.();
    onActivate();

    const hostRect = event.currentTarget.getBoundingClientRect();
    const startX = (event.clientX - hostRect.left) / scale;
    const startY = (event.clientY - hostRect.top) / scale;

    if (!isAnnotationType(activeTool)) return;
    const tool = activeTool;
    if (['highlight', 'underline', 'strikeout', 'squiggly', 'redaction', 'stamp'].includes(tool) && !hasViewportBasis()) return;

    if (tool === 'squiggly' && isTextTarget && !event.altKey) {
      const surface = event.currentTarget;
      // A selection from an earlier gesture must never create a new annotation.
      window.getSelection()?.removeAllRanges();
      listenForGesture(() => {}, (upEvent) => {
        const selection = window.getSelection();
        if (!(upEvent.target instanceof Node) || !surface.contains(upEvent.target) ||
            !selection?.anchorNode || !selection.focusNode ||
            !surface.contains(selection.anchorNode) || !surface.contains(selection.focusNode)) {
          selection?.removeAllRanges();
          return;
        }
        handleTextSelectionMouseUp(upEvent);
      }, () => { window.getSelection()?.removeAllRanges(); });
      return;
    }
    if (tool === 'squiggly' && event.altKey) event.preventDefault();

    // Multi-vertex polyline / pipe run: click vertices, double-click or Enter commits.
    if (tool === 'perimeter-takeoff') {
      if (!drawingPolyline || drawingPolyline.pageNumber !== pageNumber) {
        let firstPt: Point2D = { x: startX, y: startY };
        const snapPoints = cadObjectSnap ? collectPageSnapPoints(pageAnnotations, pageNumber) : [];
        const initialSnap = resolveLineEndpoint(
          firstPt,
          firstPt,
          snapPoints,
          false,
          {
            gridMode: cadGridMode,
            gridSpacing: cadGridSpacing,
            isoplane: cadIsoplane,
            snapEnabled: cadGridSnap,
            ortho: cadOrtho,
            polarStepDeg: cadPolarStep,
          },
        );
        if (initialSnap.snapResult?.snapped) {
          firstPt = initialSnap.snapResult.point;
        } else if (cadGridSnap && cadGridMode !== 'none') {
          firstPt = cadGridMode === 'isometric'
            ? snapToIsometricGrid(firstPt, cadGridSpacing)
            : snapToOrthogonalGrid(firstPt, cadGridSpacing);
        }
        setDrawingPolyline?.({ pageNumber, vertices: [firstPt] });
        setDrawingLineCurrent(firstPt);
      } else {
        const currentVerts = drawingPolyline.vertices;
        const lastVert = currentVerts[currentVerts.length - 1];
        const snapPoints = cadObjectSnap ? collectPageSnapPoints(pageAnnotations, pageNumber) : [];
        const nextPt = resolveLineEndpoint(
          lastVert,
          { x: startX, y: startY },
          snapPoints,
          event.shiftKey,
          {
            gridMode: cadGridMode,
            gridSpacing: cadGridSpacing,
            isoplane: cadIsoplane,
            snapEnabled: cadGridSnap,
            ortho: cadOrtho,
            polarStepDeg: cadPolarStep,
          },
        ).point;
        const distFromLast = Math.hypot(nextPt.x - lastVert.x, nextPt.y - lastVert.y);
        const nextVerts = distFromLast >= 2 ? [...currentVerts, nextPt] : currentVerts;

        if (event.detail >= 2 && nextVerts.length >= 2) {
          onCreateAnnotation(buildPolylineAnnotation(pageNumber, nextVerts, calibration));
          setDrawingPolyline?.(null);
          setDrawingLineCurrent(null);
        } else if (distFromLast >= 2) {
          setDrawingPolyline?.({ pageNumber, vertices: nextVerts });
          setDrawingLineCurrent(nextPt);
        }
      }
      return;
    }

    // Line and arrow are placed via exactly two clicks.
    if (tool === 'line' || tool === 'arrow') {
      if (!drawingLineStart || drawingLineStart.pageNumber !== pageNumber) {
        let firstX = startX;
        let firstY = startY;
        if (cadGridSnap && cadGridMode !== 'none') {
          const snapped = cadGridMode === 'isometric'
            ? snapToIsometricGrid({ x: startX, y: startY }, cadGridSpacing)
            : snapToOrthogonalGrid({ x: startX, y: startY }, cadGridSpacing);
          firstX = snapped.x;
          firstY = snapped.y;
        }
        setDrawingLineStart({ pageNumber, x: firstX, y: firstY });
        setDrawingLineCurrent({ x: firstX, y: firstY });
      } else {
        const x1 = drawingLineStart.x;
        const y1 = drawingLineStart.y;
        // Resolve the endpoint from the committing click itself; the hover
        // preview state can lag (or never update) when clicks arrive quickly.
        const endpoint = resolveLineEndpoint(
          { x: x1, y: y1 },
          { x: startX, y: startY },
          cadObjectSnap ? collectPageSnapPoints(pageAnnotations, pageNumber) : [],
          event.shiftKey,
          {
            gridMode: cadGridMode,
            gridSpacing: cadGridSpacing,
            isoplane: cadIsoplane,
            snapEnabled: cadGridSnap,
            ortho: cadOrtho,
            polarStepDeg: cadPolarStep,
          },
        ).point;
        const x2 = endpoint.x;
        const y2 = endpoint.y;

        const rectX = Math.min(x1, x2);
        const rectY = Math.min(y1, y2);
        const rectWidth = Math.max(Math.abs(x2 - x1), 8);
        const rectHeight = Math.max(Math.abs(y2 - y1), 8);

        const points = [
          x1 - rectX,
          y1 - rectY,
          x2 - rectX,
          y2 - rectY
        ];

        const annotation = buildLineAnnotation(
          tool,
          pageNumber,
          { x: rectX, y: rectY, width: rectWidth, height: rectHeight },
          points,
          // The page's fallback ruler scale is not an explicit measurement.
          // Plain Line/Arrow must not be serialized with a LineDimension intent.
          useAnnotationStore.getState().pageCalibrations[pageNumber],
        );

        onCreateAnnotation(annotation);
        setDrawingLineStart(null);
        setDrawingLineCurrent(null);
      }
      return;
    }

    // Notes and callouts support both a page click and a selection gesture.
    if (isNoteTool) {
      listenForGesture(() => {}, (upEvent) => {
        if (window.getSelection()?.toString().trim()) {
          handleTextSelectionMouseUp(upEvent);
          return;
        }
        const endX = (upEvent.clientX - hostRect.left) / scale;
        const endY = (upEvent.clientY - hostRect.top) / scale;
        if (Math.hypot(upEvent.clientX - event.clientX, upEvent.clientY - event.clientY) >= 3 ||
            endX < 0 || endY < 0 || endX > pageWidth || endY > pageHeight) return;
        onCreateAnnotation(buildAnnotation(tool, pageNumber, startX, startY));
      }, () => {});
      return;
    }

    let rawEndX = startX;
    let rawEndY = startY;
    let latestDraft: Rect = { x: startX, y: startY, width: 0, height: 0 };
    let isDrag = false;

    setShapeDraft(latestDraft);

    const updatePlacement = (moveEvent: MouseEvent) => {
      rawEndX = (moveEvent.clientX - hostRect.left) / scale;
      rawEndY = (moveEvent.clientY - hostRect.top) / scale;
      latestDraft = {
        x: Math.min(startX, rawEndX),
        y: Math.min(startY, rawEndY),
        width: Math.abs(rawEndX - startX),
        height: Math.abs(rawEndY - startY),
      };
      if (latestDraft.width > 5 || latestDraft.height > 5) isDrag = true;
      setShapeDraft({ ...latestDraft });
    };
    const onMove = (moveEvent: MouseEvent) => {
      if (moveEvent.buttons) updatePlacement(moveEvent);
    };

    const onUp = (upEvent: MouseEvent | PointerEvent) => {
      updatePlacement(upEvent);
      setShapeDraft(null);
      clearTextSelectionDraft();

      const annotation = buildAnnotation(tool, pageNumber, startX, startY);
      if (annotation.type === 'stamp') annotation.data.nativeStampBasisRotation = rotation;

      if (isDrag) {
        const finalRect: Rect = {
          x: latestDraft.x,
          y: latestDraft.y,
          width: Math.max(latestDraft.width, 8),
          height: Math.max(latestDraft.height, 8),
        };
        annotation.rect = finalRect;
      }

      onCreateAnnotation(annotation);
    };

    listenForGesture(onMove, onUp, () => { setShapeDraft(null); });
  };

  return (
    <div
      ref={pageRef}
      data-page={pageNumber}
      className="relative bg-white dark:bg-slate-900 shadow-md mb-8 transition-shadow hover:ring-1 hover:ring-slate-300"
      style={{ width: layoutSize?.width ?? renderSize?.width ?? size.width, minHeight: layoutSize?.height ?? renderSize?.height ?? size.height }}
      onClick={onActivate}
    >
      <canvas ref={canvasRef} className="block" data-raster-current={isCurrentScalePainted} style={layoutSize ? {width:layoutSize.width,height:layoutSize.height} : undefined} />
      {viewportReady && guidedSelecting && onGuidedCrop && viewportBasis?.widthPt && viewportBasis.heightPt &&
        <GuidedCropOverlay pageNumber={pageNumber} width={viewportBasis.widthPt} height={viewportBasis.heightPt} onCrop={onGuidedCrop}/>}
      {guidedReviewing && <div aria-hidden="true" className="absolute inset-0 z-[109]"
        onPointerDown={event=>event.stopPropagation()} onMouseDown={event=>event.stopPropagation()}
        onClick={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()}/> }
      {viewportReady && guidedCrop && viewportBasis?.widthPt && viewportBasis.heightPt &&
        <svg className="pointer-events-none absolute inset-0 z-[110] h-full w-full" aria-hidden="true"
          viewBox={`0 0 ${viewportBasis.widthPt} ${viewportBasis.heightPt}`} preserveAspectRatio="none">
          <rect {...guidedCrop.rect} fill="#0284c738" stroke="#0369a1" strokeWidth="2" strokeDasharray="6 3" vectorEffect="non-scaling-stroke"/>
        </svg>}

      {isPlaceholderActive && (
        <PageThumbnailPlaceholder
          pageNumber={pageNumber}
          documentKey={resolvedDocumentKey}
          width={renderSize?.width || size.width}
          height={renderSize?.height || size.height}
          isRapidScrolling={isRapidScrolling}
        />
      )}

      {cadLocation && viewportReady && (
        <div ref={cadLocationRef} role="status" data-testid="cad-source-location"
          className="pointer-events-none absolute z-40 rounded border-2 border-sky-600"
          style={{
            left: (cadLocation.bounds.x + cadLocation.bounds.width / 2) * scale,
            top: (cadLocation.bounds.y + cadLocation.bounds.height / 2) * scale,
            transform: 'translate(-50%, -50%)',
            width: Math.max(12, cadLocation.bounds.width * scale + 6),
            height: Math.max(12, cadLocation.bounds.height * scale + 6),
          }}>
          <span className="absolute left-1/2 top-0 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded bg-sky-800 px-1.5 py-0.5 text-xs text-white">
            Original CAD path
          </span>
        </div>
      )}

      {/* CAD Grid Overlay (Orthogonal / Isometric) */}
      {cadGridMode !== 'none' && (
        <CadGridOverlay
          gridMode={cadGridMode}
          isoplane={cadIsoplane}
          spacing={cadGridSpacing}
          scale={scale}
          width={renderSize?.width || size.width}
          height={renderSize?.height || size.height}
        />
      )}

      {pageOcrResult && textItems.length === 0 && (
        <OcrCanvasTextLayer
          pageIndex={pageNumber - 1}
          pageResult={pageOcrResult}
          scale={scale}
          onWordClick={(word, currentText, anchorRect) => {
            setActiveOcrWordTarget({ word, currentText, anchorRect });
          }}
        />
      )}

      {activeOcrWordTarget && (
        <InlineOcrCorrectionPopover
          word={activeOcrWordTarget.word}
          initialText={activeOcrWordTarget.currentText}
          anchorRect={activeOcrWordTarget.anchorRect}
          onCommit={(newText) => {
            const now = new Date().toISOString();
            useOcrReviewStore.getState().upsertOcrCorrection({
              id: `corr-${activeOcrWordTarget.word.id}-${Date.now()}`,
              documentFingerprint: ocrDocumentResult?.documentFingerprint || 'ocr-doc',
              targetId: activeOcrWordTarget.word.id,
              targetType: 'word',
              pageIndex: activeOcrWordTarget.word.pageIndex,
              originalText: activeOcrWordTarget.word.text,
              correctedText: newText,
              bbox: activeOcrWordTarget.word.bbox,
              createdAt: now,
              updatedAt: now,
            });
            setActiveOcrWordTarget(null);
          }}
          onClose={() => setActiveOcrWordTarget(null)}
        />
      )}

      {!viewportReady && (isTextMarkTool || ['squiggly', 'redaction', 'stamp'].includes(activeTool)) && (
        <div role="status" className="absolute top-2 left-2 z-50 rounded bg-slate-900 px-2 py-1 text-xs text-white pointer-events-none">
          {viewportInvalid ? 'Unable to determine page rotation.' : 'Loading page…'}
        </div>
      )}

      {annotationMode && activeTool === 'squiggly' && viewportReady && (
        <div className="absolute top-2 left-2 z-50 rounded bg-slate-900 px-2 py-1 text-xs text-white pointer-events-none">
          Drag over text to mark it. Hold Alt and drag to draw freely.
        </div>
      )}

      {pageOcrFocus && pageOcrFocusRect ? (
        <div
          ref={ocrFocusRef}
          data-testid="ocr-review-focus-target"
          className="absolute z-[19] pointer-events-none rounded-sm border-2 border-blue-500 bg-blue-400/15 shadow-[0_0_0_3px_rgba(59,130,246,0.18)]"
          style={{
            left: pageOcrFocusRect.x,
            top: pageOcrFocusRect.y,
            width: Math.max(2, pageOcrFocusRect.width),
            height: Math.max(2, pageOcrFocusRect.height),
          }}
        >
          {pageOcrFocus.label ? (
            <span className="absolute -top-6 left-0 max-w-52 truncate rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-medium text-white shadow">
              {pageOcrFocus.label}
            </span>
          ) : null}
        </div>
      ) : null}

      <div
        data-testid="annotation-interaction-layer"
        className="absolute inset-0"
        style={{
          pointerEvents: !isHand && (isSelectTool || isTextMarkTool || isNoteTool || isInkTool) ? 'auto' : 'none',
          userSelect: !matchingProperties && !isHand && (isSelectTool || isTextMarkTool || isNoteTool) ? 'text' : 'none',
        }}
        onMouseDown={startMarquee}
        onMouseUp={handleTextSelectionMouseUp}
      >
        {activeTool === 'ink' && inkPaths.length > 0 && (
          <svg className="absolute inset-0 pointer-events-none" width="100%" height="100%">
            {inkPaths.map((path, index) => (
              <path
                key={`ink-draft-${index}`}
                d={inkPathToSvgD(path, scale)}
                stroke={previewStyle?.borderColor ?? '#111827'}
                strokeWidth={(previewStyle?.borderWidth ?? 2) * scale}
                opacity={previewStyle?.opacity ?? 1}
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
          </svg>
        )}
        <SearchHighlightOverlay pageNumber={pageNumber} scale={scale} />

        {editingTextItems.map((item) => (
          <span
            key={item.id}
            data-text-item={item.nativeSpan ? undefined : "true"}
            data-existing-text-native-id={item.nativeSpan?.id}
            data-existing-text-native-members={item.nativeSpan?.nativeRow?.length}
            title={item.nativeSpan?.nativeRow ? 'Native text row · Alt + double-click for individual run' : undefined}
            data-existing-text-source-index={
              item.nativeSpan ? undefined : item.sourceIndex
            }
            data-existing-text-selected={
              isSelectedTextItem(item) ? 'true' : 'false'
            }
            onDoubleClick={(event) => {
              if (matchPropertiesActive() || !isSelectTool) return;
              const target = selectionTarget(item, event);
              if (!target) return;
              const sourceIndex = target.sourceIndex;
              if (
                !existingTextPageId
                || typeof sourceIndex !== 'number'
                || !Number.isInteger(
                  sourceIndex,
                )
                || sourceIndex < 0
              ) {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              clearTextSelectionDraft();
              onSelectExistingText(
                pageNumber,
                existingTextPageId,
                sourceIndex,
                target.nativeSpan,
              );
              setInlineEditingTarget({
                pageNumber,
                pageId: existingTextPageId,
                sourceIndex,
                revisionId: resolvedDocumentKey,
                nativeSpan: target.nativeSpan,
                initialText: target.text,
                bounds: {
                  left: target.x,
                  top: target.y,
                  width: target.width,
                  height: target.height,
                  fontSize: target.fontSize,
                },
              });
            }}
            onPointerUp={(event) => {
              if (
                matchPropertiesActive() || !isSelectTool
                || event.pointerType !== 'touch'
              ) {
                return;
              }

              const target = selectionTarget(item, event);
              if (!target) return;
              const sourceIndex = target.sourceIndex;
              if (
                !existingTextPageId
                || typeof sourceIndex !== 'number'
                || !Number.isInteger(
                  sourceIndex,
                )
                || sourceIndex < 0
              ) {
                return;
              }

              const browserSelection =
                window.getSelection()
                  ?.toString()
                  .trim()
                ?? '';
              if (browserSelection) {
                return;
              }

              event.preventDefault();
              event.stopPropagation();
              clearTextSelectionDraft();
              onSelectExistingText(
                pageNumber,
                existingTextPageId,
                sourceIndex,
                target.nativeSpan,
              );
            }}
            style={{
              position: 'absolute',
              left: item.x,
              top: item.y,
              width: item.width,
              height: item.height,
              fontSize: item.fontSize,
              clipPath: item.hitPolygon ? `polygon(${item.hitPolygon.map(([x,y]) => `${x-item.x}px ${y-item.y}px`).join(',')})` : undefined,
              lineHeight: `${item.height}px`,
              fontFamily: 'sans-serif',
              whiteSpace: 'pre',
              color: 'transparent',
              visibility:
                currentInlineTarget
                && currentInlineTarget.pageNumber === pageNumber
                && (currentInlineTarget.nativeSpan ? currentInlineTarget.nativeSpan.id === item.nativeSpan?.id : !item.nativeSpan && currentInlineTarget.sourceIndex === item.sourceIndex)
                  ? 'hidden'
                  : 'visible',
              backgroundColor:
                isSelectedTextItem(item)
                  ? 'rgba(59, 130, 246, 0.18)'
                  : undefined,
              boxShadow:
                isSelectedTextItem(item)
                  ? 'inset 0 0 0 1px rgba(37, 99, 235, 0.55)'
                  : undefined,
              userSelect: item.nativeSpan ? 'none' : 'text',
              WebkitUserSelect: item.nativeSpan ? 'none' : 'text',
            }}
          >
            {item.nativeSpan ? null : item.text}
          </span>
        ))}

        {currentInlineTarget && currentInlineTarget.pageNumber === pageNumber && (
          <InlineExistingTextEditor
            key={JSON.stringify([resolvedDocumentKey, currentInlineTarget.pageId, currentInlineTarget.nativeSpan?.id ?? currentInlineTarget.sourceIndex, currentInlineTarget.mode])}
            pageNumber={currentInlineTarget.pageNumber}
            pageId={currentInlineTarget.pageId}
            sourceIndex={currentInlineTarget.sourceIndex}
            nativeSpan={currentInlineTarget.nativeSpan}
            initialText={currentInlineTarget.initialText}
            mode={currentInlineTarget.mode}
            bounds={currentInlineTarget.bounds}
            workingBytes={workingBytes}
            documentKey={resolvedDocumentKey}
            onCommitSuccess={() => setInlineEditingTarget(null)}
            onCancel={() => setInlineEditingTarget(null)}
          />
        )}

        {selectedExistingTextSourceIndex !== null &&
          (!currentInlineTarget || currentInlineTarget.pageNumber !== pageNumber) && (
            <ExistingTextFrameOverlay
              pageNumber={pageNumber}
              pageId={existingTextPageId ?? ''}
              scale={scale}
              viewportWidth={size.width}
              viewportHeight={size.height}
              workingBytes={workingBytes}
              documentKey={resolvedDocumentKey}
              selectedSourceIndex={selectedExistingTextSourceIndex}
              nativeSpan={selectedNativeSpan}
              textItem={selectedTextItem}
              onDeselect={() => onDeselectExistingText?.()}
              onOpenEditor={(mode, event) => {
                const targetItem = selectedTextItem && event?.altKey
                  ? selectionTarget(selectedTextItem, event) : selectedTextItem;
                if (!existingTextPageId || !targetItem || typeof targetItem.sourceIndex !== 'number') return;
                if (targetItem.id !== selectedTextItem?.id) {
                  onSelectExistingText(pageNumber, existingTextPageId, targetItem.sourceIndex, targetItem.nativeSpan);
                }
                setInlineEditingTarget({
                  pageNumber,
                  pageId: existingTextPageId,
                  sourceIndex: targetItem.sourceIndex,
                  revisionId: resolvedDocumentKey,
                  nativeSpan: targetItem.nativeSpan,
                  initialText: targetItem.text,
                  mode,
                  bounds: {
                    left: targetItem.x,
                    top: targetItem.y,
                    width: targetItem.width,
                    height: targetItem.height,
                    fontSize: targetItem.fontSize,
                  },
                });
              }}
            />
          )}
      </div>

      <NativePageFillOverlay doc={doc} bytes={workingBytes} revisionId={resolvedDocumentKey}
        pageId={existingTextPageId} pageNumber={pageNumber} scale={scale}
        enabled={isSelectTool && viewportReady && !isPlaceholderActive && !isRapidScrolling && !guidedSelecting && !guidedReviewing}
        onSelect={() => { setInlineEditingTarget(null); onDeselectExistingText?.(); onClearSelection(); clearTextSelectionDraft(); }} />

      {textSelectionDraft && (
        <>
          {textSelectionDraft.rects.map((rect, index) => (
            <div
              key={`sel-${index}`}
              className="absolute pointer-events-none bg-yellow-300/35 border border-yellow-400/40"
              style={{
                left: rect.x * scale,
                top: rect.y * scale,
                width: rect.width * scale,
                height: rect.height * scale,
              }}
            />
          ))}

          {isSelectTool && (
            <TextSelectionActionBubble
              pageWidth={pageWidth}
              pageHeight={pageHeight}
              scale={scale}
              unionRect={textSelectionDraft.unionRect}
              selectedText={textSelectionDraft.text}
              onHighlight={createHighlightsFromSelection}
              onUnderline={createUnderlineFromSelection}
              onStrikeout={createStrikeoutFromSelection}
              onSquiggly={createSquigglyFromSelection}
              onStickyNote={() => createNoteFromSelection('sticky-note')}
              onCallout={() => createNoteFromSelection('callout')}
              onDismiss={clearTextSelectionDraft}
            />
          )}
        </>
      )}

      <div
        data-testid="annotation-placement-layer"
        className={`absolute inset-0 ${
          activeTool !== 'select' ? 'cursor-crosshair' : ''
        }`}
        style={{ pointerEvents: !isHand && isPlacementOnlyTool ? 'auto' : 'none', zIndex: isPlacementOnlyTool || isInkTool ? 13 : 0 }}
      >
        {/* Rubber-band preview while dragging to draw */}
        {shapeDraft && activeTool === 'shape-cloud' && shapeDraft.width > 0 && shapeDraft.height > 0 && (
          <svg className="absolute pointer-events-none" aria-hidden="true"
            style={{ left: shapeDraft.x * scale, top: shapeDraft.y * scale }}
            width={shapeDraft.width * scale} height={shapeDraft.height * scale}
            viewBox={`0 0 ${shapeDraft.width} ${shapeDraft.height}`}>
            <path d={cloudArcSvgPath(shapeDraft.width, shapeDraft.height, cloudArcStyle, cloudPreviewWidth)}
              stroke={cloudPreviewStroke} strokeWidth={cloudPreviewWidth} strokeDasharray={cloudPreviewDash}
              fill={previewStyle?.backgroundColor ?? 'none'} opacity={previewStyle?.opacity ?? 1} strokeLinejoin="round" />
          </svg>
        )}
        {shapeDraft && activeTool !== 'shape-cloud' && (
          <div
            className="absolute pointer-events-none"
            style={{
              left: shapeDraft.x * scale,
              top: shapeDraft.y * scale,
              width: Math.max(shapeDraft.width * scale, 1),
              height: Math.max(shapeDraft.height * scale, 1),
              borderWidth: previewStyle?.borderWidth === undefined ? 2 : previewStyle.borderWidth * scale,
              borderStyle: previewStyle?.borderStyle ?? 'dashed',
              borderColor: previewStyle?.borderColor ?? '#3b82f6',
              background: previewStyle?.backgroundColor ?? 'rgba(59,130,246,0.06)',
              opacity: previewStyle?.opacity ?? 1,
              borderRadius: activeTool === 'shape-ellipse' ? '50%' : 2,
            }}
          />
        )}
        {/* Dashed line/arrow preview while placing with click events */}
        {cadSheetActive && drawingLineStart && drawingLineStart.pageNumber === pageNumber && drawingLineCurrent && (
          <svg className="absolute inset-0 pointer-events-none w-full h-full" style={{ overflow: 'visible' }}>
            <defs>
              <marker id={linePreviewId + '-arrow'} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto-start-reverse">
                <path d="M 0 0 L 8 4 L 0 8 z" fill={linePreviewColor} />
              </marker>
              <marker id={linePreviewId + '-circle'} markerWidth="8" markerHeight="8" refX="4" refY="4">
                <circle cx="4" cy="4" r="3" fill={linePreviewColor} />
              </marker>
              <marker id={linePreviewId + '-square'} markerWidth="8" markerHeight="8" refX="4" refY="4">
                <rect x="1" y="1" width="6" height="6" fill={linePreviewColor} />
              </marker>
            </defs>
            <line
              x1={drawingLineStart.x * scale}
              y1={drawingLineStart.y * scale}
              x2={drawingLineCurrent.x * scale}
              y2={drawingLineCurrent.y * scale}
              stroke={linePreviewColor}
              strokeWidth={(previewStyle?.borderWidth ?? 2) * scale}
              strokeOpacity={previewStyle?.opacity ?? 1}
              strokeDasharray={linePreviewDash}
              markerStart={linePreviewStart === 'none' ? undefined : 'url(#' + linePreviewId + '-' + linePreviewStart + ')'}
              markerEnd={linePreviewEnd === 'none' ? undefined : 'url(#' + linePreviewId + '-' + linePreviewEnd + ')'}
            />
          </svg>
        )}
        {/* CAD Magnetic Snap Indicator Overlay */}
        {drawingLineStart && drawingLineStart.pageNumber === pageNumber && (
          <SnapIndicatorOverlay
            snapResult={activeSnapResult ?? null}
            originPoint={drawingLineStart ? { x: drawingLineStart.x, y: drawingLineStart.y } : undefined}
            isAngleConstrained={isAngleConstrained}
            scale={scale}
          />
        )}
        {/* Real-time Cursor Polar Tracking HUD */}
        {cadSheetActive && drawingLineStart && drawingLineStart.pageNumber === pageNumber && drawingLineCurrent && (
          <CursorPolarTrackingHud
            origin={{ x: drawingLineStart.x, y: drawingLineStart.y }}
            current={drawingLineCurrent}
            scale={scale}
            calibration={calibration}
            isAngleConstrained={isAngleConstrained}
            isoplane={cadIsoplane}
          />
        )}
        {/* Multi-vertex polyline preview + snap + polar HUD */}
        {drawingPolyline && drawingPolyline.pageNumber === pageNumber && drawingPolyline.vertices.length > 0 && (
          <>
            <svg
              data-testid="polyline-draft-preview"
              className="absolute inset-0 pointer-events-none w-full h-full"
              style={{ overflow: 'visible' }}
            >
              <polyline
                points={[
                  ...drawingPolyline.vertices.map((v) => `${v.x * scale},${v.y * scale}`),
                  ...(drawingLineCurrent ? [`${drawingLineCurrent.x * scale},${drawingLineCurrent.y * scale}`] : []),
                ].join(' ')}
                fill="none"
                stroke={linePreviewColor}
                strokeWidth={(previewStyle?.borderWidth ?? 2) * scale}
                strokeOpacity={previewStyle?.opacity ?? 1}
                strokeDasharray="5 3"
                strokeLinejoin="round"
              />
              {drawingPolyline.vertices.map((v, idx) => (
                <circle
                  key={`poly-v-${idx}`}
                  cx={v.x * scale}
                  cy={v.y * scale}
                  r={4}
                  fill="#ffffff"
                  stroke="#2563eb"
                  strokeWidth={2}
                />
              ))}
            </svg>
            <SnapIndicatorOverlay
              snapResult={activeSnapResult ?? null}
              originPoint={drawingPolyline.vertices[drawingPolyline.vertices.length - 1]}
              isAngleConstrained={isAngleConstrained}
              scale={scale}
            />
            {cadSheetActive && drawingLineCurrent && (
              <CursorPolarTrackingHud
                origin={drawingPolyline.vertices[drawingPolyline.vertices.length - 1]}
                current={drawingLineCurrent}
                scale={scale}
                calibration={calibration}
                isAngleConstrained={isAngleConstrained}
                isoplane={cadIsoplane}
              />
            )}
          </>
        )}
        {pageAnnotations
        .slice()
        .sort((a, b) => (a.data?.zIndex ?? 0) - (b.data?.zIndex ?? 0))
        .map((annotation) => {
          let NodeComponent: React.FC<AnnotationRendererProps>;

          try {
            NodeComponent = annotationRegistry.get(annotation.type) as React.FC<AnnotationRendererProps>;
          } catch (err) {
            logError('annotation', 'Missing annotation renderer in workspace', {
              annotationType: annotation.type,
              error: String(err),
            });
            return (
              <div
                key={annotation.id}
                style={{
                  position: 'absolute',
                  left: annotation.rect.x * scale,
                  top: annotation.rect.y * scale,
                  width: 80, height: 24,
                  background: 'rgba(255,0,0,0.15)',
                  border: '1px dashed red',
                  fontSize: 10, color: 'red',
                  display: 'flex', alignItems: 'center', padding: '0 4px',
                }}
              >
                unknown: {annotation.type}
              </div>
            );
          }

          const selected = !matchingProperties && selectedAnnotationIds.includes(annotation.id);
          const vertexDraft = draftVertices[annotation.id];
          const rawRect = vertexDraft?.rect ?? draftRects[annotation.id] ?? annotation.rect;
          const linePoints = draftLinePoints[annotation.id];
          const displayAnnotation = groupDraftData[annotation.id]
            ? {...annotation,rect:rawRect,data:groupDraftData[annotation.id]}
            : vertexDraft
            ? {
                ...annotation,
                rect: vertexDraft.rect,
                data: {
                  ...annotation.data,
                  points: vertexDraft.points,
                  coordinateSpace: vertexDraft.coordinateSpace,
                },
              }
            : (annotation.type === 'ink' ||
                annotation.type === 'shape-polygon' ||
                annotation.type === 'area-takeoff' ||
                annotation.type === 'perimeter-takeoff') &&
              rawRect !== annotation.rect
              ? { ...annotation, rect: rawRect, data: remapAnnotationGeometry(annotation, rawRect) }
              : (annotation.type === 'line' || annotation.type === 'arrow') && linePoints
                ? { ...annotation, rect: rawRect, data: { ...annotation.data, points: linePoints } }
                : (annotation.type === 'line' || annotation.type === 'arrow') &&
                    annotation.data.coordinateSpace === 'page' &&
                    rawRect !== annotation.rect
                  ? { ...annotation, rect: rawRect, data: remapAnnotationGeometry(annotation, rawRect) }
                  : annotation.type === 'callout' && rawRect !== annotation.rect
                    ? { ...annotation, rect: rawRect }
                    : annotation;
          const scaledRect = {
            x: rawRect.x * scale,
            y: rawRect.y * scale,
            width: rawRect.width * scale,
            height: rawRect.height * scale,
          };
          const anchor = readAnchor(displayAnnotation, draftAnchors[annotation.id]);
          const knee = readKnee(
            displayAnnotation,
            draftKnees[annotation.id],
            anchor,
            rawRect,
          );

          const editedAppearance = nativePreviews.editedImages?.[annotation.id];
          const sourceAppearance = editedAppearance ?? (annotation.data.nativeAppearanceRef&&!annotation.data.nativeCopySource?.assetId
            ? nativePreviews.images[annotation.data.nativeAppearanceRef]
            : undefined);
          // Do not draw substitute text or geometry while original artwork
          // is loading. A failed original preview also remains selectable
          // without presenting distorted substitute artwork as PDF contents.
          const calloutDraft = annotation.type === 'callout' && (rawRect !== annotation.rect
            || annotation.id in draftAnchors || annotation.id in draftKnees);
          const PreviewComponent: React.FC<AnnotationRendererProps> =
            isNativeAppearancePreviewCandidate(annotation)
            && (annotation.data.nativeAppearanceDirty !== true || Boolean(editedAppearance))
            && !calloutDraft
              ? NativeAppearanceNode
              : NodeComponent;

          return (
            <PreviewComponent
              key={annotation.id}
              annotation={editedAppearance ? { ...displayAnnotation, data:{ ...displayAnnotation.data, opacity:1 } } : displayAnnotation}
              rect={scaledRect}
              scale={scale}
              isSelected={selected}
              isEditing={!matchingProperties && activeEdit?.id === annotation.id}
              editingValue={activeEdit?.value ?? ''}
              pageRotation={rotation}
              nativeAppearanceUrl={sourceAppearance}
              nativeAppearanceState={annotation.data.nativeAppearanceRef && !sourceAppearance
                ? nativePreviews.state === 'loading' ? 'loading' : 'unavailable'
                : undefined}
              onSelect={(event: React.PointerEvent<HTMLDivElement>) => {
                event.stopPropagation();
                clearTextSelectionDraft();
                if (handleMatchPropertiesPick(annotation.id)) { event.preventDefault(); return; }
                if (event.metaKey || event.ctrlKey || useEditorStore.getState().annotationMultiSelect) {
                  onToggleSelection(annotation.id);
                } else if (event.shiftKey) {
                  onSetSelection([...new Set([...selectedAnnotationIds, annotation.id])]);
                } else if (!selected) {
                  onSetSingleSelection(annotation.id);
                }
              }}
              onTransformStart={(event: React.PointerEvent<HTMLDivElement>, mode: 'move' | 'resize' | 'move-all') => startTransform(event, annotation, mode)}
              onDoubleClick={() => {
                if (matchPropertiesActive() || !isCurrentPage() || annotation.data?.locked === true || pendingCalloutLeaders.current.has(annotation.id)) return;
                const edit = { identity: pageIdentity, id: annotation.id, value: readText(annotation) };
                editingRef.current = edit;
                setEditingState(edit);
              }}
              showEngineeringLabels={false}
              onCommitEdit={(v: string, stylePatch?: Record<string, unknown>) => commitTextEdit(annotation, v, activeEdit, stylePatch)}
              {...(annotation.type === 'callout' ? {
                anchorPoint: anchor,
                kneePoint: knee,
                ...(annotation.data.locked !== true && !annotation.data.nativeCalloutLeaderReadOnly && {
                  onAnchorDragStart: (event: React.PointerEvent<SVGCircleElement>) => startAnchorDrag(event, annotation),
                  onKneeDragStart: (event: React.PointerEvent<SVGElement>, initialKnee: Point2D) => startKneeDrag(event, annotation, initialKnee),
                }),
              } : {})}
              {...(['line', 'arrow', 'perimeter-takeoff', 'shape-polygon', 'area-takeoff'].includes(annotation.type) ? {
                onVertexDragStart: (event: React.PointerEvent<SVGElement>, vertexIndex: number) =>
                  startVertexDrag(event, annotation, vertexIndex),
                onInsertMidpointVertex: (segmentIndex: number, midpoint: Point2D) => {
                  if (!isCurrentPage() || annotation.data?.locked === true) return;
                  const patch = insertAnnotationVertex(annotation, segmentIndex, midpoint);
                  if (!patch) return;
                  onCommitAnnotation(annotation.id, {
                    rect: patch.rect,
                    data: {
                      ...annotation.data,
                      points: patch.points,
                      coordinateSpace: patch.coordinateSpace,
                    },
                  });
                },
                onDeleteVertex: (vertexIndex: number) => {
                  if (!isCurrentPage() || annotation.data?.locked === true) return;
                  const patch = deleteAnnotationVertex(annotation, vertexIndex);
                  if (!patch) return;
                  onCommitAnnotation(annotation.id, {
                    rect: patch.rect,
                    data: {
                      ...annotation.data,
                      points: patch.points,
                      coordinateSpace: patch.coordinateSpace,
                    },
                  });
                },
              } : {})}
            />
          );
        })}
        {vertexSnapResult?.snapped && (
          <SnapIndicatorOverlay
            snapResult={vertexSnapResult}
            scale={scale}
          />
        )}
        {marquee && (
          <div
            className="absolute pointer-events-none border border-blue-500 bg-blue-200/20"
            style={{
              left: marquee.x * scale,
              top: marquee.y * scale,
              width: marquee.width * scale,
              height: marquee.height * scale,
            }}
          />
        )}
        {(isPlacementOnlyTool || isInkTool || isNoteTool) && (
          <div
            data-testid="annotation-creation-hit-target"
            className="absolute inset-0"
            style={{ pointerEvents: isHand ? 'none' : 'auto', zIndex: 100 }}
            onMouseDown={isInkTool ? startMarquee : startShapeDraw}
          >
            {(isNoteTool || activeTool === 'squiggly') && textItems.map((item) => (
              <span
                key={item.id}
                data-text-item="true"
                aria-hidden="true"
                style={{
                  position: 'absolute', left: item.x, top: item.y,
                  width: item.width, height: item.height, fontSize: item.fontSize,
                  lineHeight: `${item.height}px`, fontFamily: 'sans-serif',
                  whiteSpace: 'pre', color: 'transparent', userSelect: 'text',
                  WebkitUserSelect: 'text',
                }}
              >{item.text}</span>
            ))}
          </div>
        )}
      </div>

      {showCalloutOverlay && (
        <CalloutOverlay
          pageNumber={pageNumber}
          scale={scale}
          pageDimensions={renderSize || size}
          ocrViewport={ocrViewport}
        />
      )}

      <WriterOverlayLayer
        pageNumber={pageNumber}
        viewport={{
          pdfWidth: renderSize?.width || size.width,
          pdfHeight: renderSize?.height || size.height,
          scale,
          rotation: 0,
        }}
      />

      <AcroFormOverlay
        pageNumber={pageNumber}
        scale={scale}
      />

      <EquationOverlay
        ocrStore={ocrStore}
        pageNumber={pageNumber}
        scale={scale}
      />

      <div className="absolute top-2 right-2 bg-slate-900/70 text-white text-xs px-2 py-1 rounded">
        Page {pageNumber}
      </div>
    </div>
  );
};

const PageSurfaceMemo = React.memo(
  PageSurface,
  (prev, next) =>
    prev.doc === next.doc &&
    prev.layoutSize?.width === next.layoutSize?.width && prev.layoutSize?.height === next.layoutSize?.height &&
    prev.documentKey === next.documentKey &&
    prev.pageNumber === next.pageNumber &&
    prev.scale === next.scale &&
    prev.activeTool === next.activeTool &&
    prev.pageAnnotations === next.pageAnnotations &&
    prev.selectedAnnotationIds === next.selectedAnnotationIds &&
    prev.existingTextPageId === next.existingTextPageId &&
    prev.selectedExistingTextSourceIndex === next.selectedExistingTextSourceIndex &&
    prev.selectedNativeSpan === next.selectedNativeSpan &&
    prev.onSelectExistingText === next.onSelectExistingText &&
    prev.onDeselectExistingText === next.onDeselectExistingText &&
    prev.drawingLineStart === next.drawingLineStart &&
    prev.drawingPolyline === next.drawingPolyline &&
    prev.drawingLineCurrent === next.drawingLineCurrent &&
    prev.activeSnapResult === next.activeSnapResult &&
    prev.isAngleConstrained === next.isAngleConstrained &&
    prev.cadGridMode === next.cadGridMode &&
    prev.cadIsoplane === next.cadIsoplane &&
    prev.cadGridSpacing === next.cadGridSpacing &&
    prev.cadGridSnap === next.cadGridSnap &&
    prev.cadSheetActive === next.cadSheetActive &&
    prev.cadObjectSnap === next.cadObjectSnap &&
    prev.cadOrtho === next.cadOrtho &&
    prev.cadPolarStep === next.cadPolarStep &&
    prev.guidedSelecting === next.guidedSelecting &&
    prev.guidedReviewing === next.guidedReviewing &&
    prev.guidedCrop === next.guidedCrop &&
    prev.onGuidedCrop === next.onGuidedCrop &&
    prev.cadLocation === next.cadLocation &&
    prev.onRevealCadLocation === next.onRevealCadLocation &&
    prev.calibration === next.calibration,
);














function setBodyUserSelect(value: string): void {
  if (typeof document !== 'undefined' && document.body) {
    document.body.style.userSelect = value;
  }
}

function buildLineAnnotation(
  type: 'line' | 'arrow',
  pageNumber: number,
  rect: Rect,
  points: number[],
  calibration?: ScaleCalibration,
): PdfAnnotation {
  const timestamp = Date.now();
  return {
    id: uuidv4(), type, pageNumber, rect,
    data: newAnnotationToolData(type, {
      borderColor: '#111827',
      points,
      coordinateSpace: 'rect-local',
      ...(type === 'arrow' ? { lineEndCap: 'arrow' } : {}),
      ...(calibration
        ? {
            dimensionScale: calibration.scaleRatio,
            dimensionUnit: calibration.unit,
            dimensionPrecision: calibration.precision,
          }
        : {}),
    }),
    createdAt: timestamp, updatedAt: timestamp,
  };
}

function buildPolylineAnnotation(
  pageNumber: number,
  vertices: Point2D[],
  calibration?: ScaleCalibration,
  existingAnnotations: PdfAnnotation[] = useAnnotationStore.getState().annotations,
): PdfAnnotation {
  const timestamp = Date.now();
  const flatPoints: number[] = [];
  for (const v of vertices) {
    flatPoints.push(v.x, v.y);
  }
  const rect = computeRectFromPagePoints(flatPoints, 8);
  const tableState = usePipingTableStore.getState();
  const cadState = useCadModelingStore.getState();
  const branchDraft = tableState.activeBranchDraft;
  const branchData = branchDraft
    ? buildBranchAnnotationData(branchDraft, calibration)
    : {
        branchName: deriveNextBranchTag(cadState.pipingBranchName, existingAnnotations),
        startNodeNumber: deriveNextStartNodeNumber(existingAnnotations),
        elevationZ: cadState.pipingElevationZ,
        routingMode: cadState.pipingRoutingMode,
      };
  const data: AnnotationData = {
    borderColor: '#2563eb',
    borderWidth: 2,
    borderStyle: 'solid',
    points: flatPoints,
    coordinateSpace: 'page',
    isPipeRun: true,
    ...branchData,
    ...(calibration
      ? {
          dimensionScale: calibration.scaleRatio,
          dimensionUnit: calibration.unit,
          dimensionPrecision: calibration.precision,
        }
      : {}),
  };
  return {
    id: uuidv4(),
    type: 'perimeter-takeoff',
    pageNumber,
    rect,
    data: useEngineeringStore.getState().traceOwner || branchDraft ? data : newAnnotationToolData('perimeter-takeoff', data),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function buildAnnotation(
  tool: AnnotationType,
  pageNumber: number,
  x: number,
  y: number,
): PdfAnnotation {
  const draft = buildAnnotationDraft(tool, pageNumber, x, y);
  const data = newAnnotationToolData(draft.type, draft.data);
  const rect = (draft.type === 'callout' || draft.type === 'textbox') && data.autoSize !== false
    ? autoSizeRectForText(data.text ?? '', data.fontSize ?? 12, draft.rect)
    : draft.rect;
  if (draft.type === 'callout' && data.anchor) {
    return { ...draft, rect, data: { ...data, knee: computeDefaultCalloutKnee(rect, data.anchor) } };
  }
  return { ...draft, rect, data };
}

function buildAnnotationDraft(
  tool: AnnotationType,
  pageNumber: number,
  x: number,
  y: number,
): PdfAnnotation {
  const now = Date.now();
  const common = {
    id: uuidv4(),
    pageNumber,
    createdAt: now,
    updatedAt: now,
  };

  switch (tool) {
    case 'highlight':
      return {
        ...common,
        type: 'highlight',
        rect: { x, y, width: 180, height: 26 },
        data: {
          backgroundColor: '#fde047',
          borderColor: '#facc15',
          opacity: 0.38,
        },
      };

    case 'underline':
    case 'strikeout':
      return {
        ...common,
        type: tool,
        rect: { x, y, width: 180, height: 16 },
        data: { borderColor: '#dc2626' },
      };

    case 'shape-rect':
    case 'shape-ellipse':
    case 'shape-polygon':
    case 'shape-cloud':
      return {
        ...common,
        type: tool,
        rect: { x, y, width: 180, height: 60 },
        data: {
          backgroundColor: 'transparent',
          borderColor: '#3b82f6',
          borderWidth: 2,
          ...(tool === 'shape-polygon' ? { points: [x + 90, y, x + 180, y + 60, x, y + 60] } : {}),
          ...(tool === 'shape-cloud' ? { cloudArcStyle: useEditorStore.getState().cloudArcStyle } : {}),
        },
      };

    case 'redaction':
      return {
        ...common,
        type: 'redaction',
        rect: { x, y, width: 180, height: 26 },
        data: {
          backgroundColor: '#000000',
          borderColor: '#000000',
          borderWidth: 2,
        },
      };

    case 'squiggly':
      return {
        ...common,
        type: 'squiggly',
        rect: { x, y, width: 180, height: 16 },
        data: {
          borderColor: '#ef4444',
          borderWidth: 1.5,
        },
      };

    case 'stamp':
      return {
        ...common,
        type: 'stamp',
        rect: { x, y, ...DEFAULT_STAMP_SIZE },
        data: {
          text: 'APPROVED',
          backgroundColor: '#fef2f2',
          borderColor: '#ef4444',
          textColor: '#b91c1c',
          fontWeight: 'bold',
          fontSize: 14,
          autoSize: false,
        },
      };

    case 'comment':
      return {
        ...common,
        type: 'comment',
        rect: autoSizeRectForText('New note', 12, { x, y, width: 200, height: 72 }),
        data: {
          text: 'New note',
          title: 'Note',
          backgroundColor: '#fff7cc',
          borderColor: '#d4b106',
          textColor: '#111827',
          fontSize: 12,
          autoSize: true,
        },
      };

    case 'callout':
      return {
        ...common,
        type: 'callout',
        rect: { x: x + 26, y: y - 12, width: 220, height: 64 },
        data: {
          text: 'New callout',
          backgroundColor: '#ffffff',
          borderColor: '#475569',
          textColor: '#111827',
          fontSize: 12,
          autoSize: true,
          anchor: { x, y },
          leaderStyle: 'elbow',
          arrowHead: 'open',
        },
      };

    case 'line':
      return {
        ...common,
        type: 'line',
        rect: { x, y, width: 180, height: 40 },
        data: {
          borderColor: '#111827',
          points: [0, 20, 180, 20],
        },
      };

    case 'arrow':
      return {
        ...common,
        type: 'arrow',
        rect: { x, y, width: 180, height: 40 },
        data: {
          borderColor: '#111827',
          points: [0, 20, 180, 20],
        },
      };

    case 'ink':
      return {
        ...common,
        type: 'ink',
        rect: { x, y, width: 40, height: 40 },
        data: {
          borderColor: '#111827',
          borderWidth: 2,
          paths: [],
        },
      };

    case 'sticky-note':
      return {
        ...common,
        type: 'sticky-note',
        rect: { x, y, width: 28, height: 28 }, // Collapsed size
        data: {
          text: 'New note',
          author: 'Current User',
          backgroundColor: '#fde047',
          borderColor: '#facc15',
          isCollapsed: false,
        },
      };

    default:
      return {
        ...common,
        type: 'textbox',
        rect: { x, y, width: 220, height: 40 },
        data: {
          text: 'New text box',
          backgroundColor: '#ffffff',
          borderColor: '#60a5fa',
          textColor: '#0f172a',
          fontSize: 12,
          autoSize: true,
        },
      };
  }
}

function buildTextMarkupAnnotation(type: 'highlight' | 'underline' | 'strikeout' | 'squiggly', pageNumber: number, rect: Rect): PdfAnnotation {
  return { ...buildAnnotation(type, pageNumber, rect.x, rect.y), rect };
}

function buildCalloutFromSelection(
  pageNumber: number,
  sourceRect: Rect,
  text: string,
  pageWidth: number,
  pageHeight: number,
): PdfAnnotation {
  const now = Date.now();
  const anchor = {
    x: sourceRect.x + sourceRect.width / 2,
    y: sourceRect.y + sourceRect.height / 2,
  };

  const data = newAnnotationToolData('callout', {
    text,
    backgroundColor: '#ffffff',
    borderColor: '#475569',
    textColor: '#111827',
    fontSize: 12,
    autoSize: true,
    anchor,
    leaderStyle: 'elbow',
    arrowHead: 'open',
  });
  const base = {
    x: sourceRect.x + sourceRect.width + 24,
    y: Math.max(8, sourceRect.y - 8),
    width: 220,
    height: 64,
  };
  const seeded = data.autoSize === false ? base : autoSizeRectForText(text, data.fontSize ?? 12, base);

  const clamped = {
    ...seeded,
    x: clamp(seeded.x, 0, Math.max(0, pageWidth - seeded.width)),
    y: clamp(seeded.y, 0, Math.max(0, pageHeight - seeded.height)),
  };
  const knee = computeDefaultCalloutKnee(clamped, anchor);

  return {
    id: uuidv4(),
    type: 'callout',
    pageNumber,
    rect: clamped,
    data: { ...data, knee },
    createdAt: now,
    updatedAt: now,
  };
}

function buildStickyNoteFromSelection(
  pageNumber: number,
  sourceRect: Rect,
  text: string,
  pageWidth: number,
  pageHeight: number,
): PdfAnnotation {
  const now = Date.now();
  const noteX = clamp(sourceRect.x + sourceRect.width + 12, 0, Math.max(0, pageWidth - 28));
  const noteY = clamp(sourceRect.y, 0, Math.max(0, pageHeight - 28));
  return {
    id: uuidv4(),
    type: 'sticky-note',
    pageNumber,
    rect: { x: noteX, y: noteY, width: 28, height: 28 },
    data: newAnnotationToolData('sticky-note', {
      text: `Note on: "${text.length > 60 ? text.slice(0, 57) + '...' : text}"`,
      author: 'Current User',
      backgroundColor: '#fde047',
      borderColor: '#facc15',
      isCollapsed: false,
      attachedSelectionRect: sourceRect,
    }),
    createdAt: now,
    updatedAt: now,
  };
}

function isTextLike(type: AnnotationType): boolean {
  // Native Text notes are icons: editing their contents must not resize their
  // PDF rectangle or make an otherwise unchanged copied appearance invalid.
  return type === 'textbox' || type === 'stamp' || type === 'callout';
}

function readText(annotation: PdfAnnotation): string {
  if (typeof annotation.data.text === 'string') return annotation.data.text;
  if (typeof annotation.data.content === 'string') return annotation.data.content;
  return '';
}

function readFontSize(annotation: PdfAnnotation): number {
  return typeof annotation.data.fontSize === 'number' ? annotation.data.fontSize : 12;
}





function readAnchor(
  annotation: PdfAnnotation,
  draftAnchor?: Point2D | null,
): Point2D | null {
  if (draftAnchor !== undefined && draftAnchor !== null) {
    return draftAnchor;
  }
  const anchor = annotation.type === 'callout' ? primaryCalloutLeader(annotation.data)?.anchor : annotation.data.anchor;
  if (
    anchor &&
    typeof anchor === 'object' &&
    typeof (anchor as { x?: unknown }).x === 'number' &&
    typeof (anchor as { y?: unknown }).y === 'number'
  ) {
    return anchor as Point2D;
  }
  return null;
}

function readKnee(
  annotation: PdfAnnotation,
  draftKnee: Point2D | null | undefined,
  anchor: Point2D | null,
  rect: Rect,
): Point2D | null {
  if (draftKnee !== undefined) {
    return draftKnee;
  }
  if (annotation.type !== 'callout' || !anchor) return null;
  const leader = primaryCalloutLeader(annotation.data);
  return resolveCalloutLeaderKnee({ ...leader, id: leader?.id ?? 'primary', anchor }, rect);
}

function calloutPointUpdate(
  annotation: PdfAnnotation,
  points: Partial<Pick<PdfAnnotation['data'], 'anchor' | 'knee' | 'leaderStyle'>>,
): PdfAnnotation['data'] {
  const data = { ...annotation.data, ...points };
  // /CL is the native primary leader. App-only multi-leader drafts also keep
  // their first branch synchronized with the points edited on the page.
  if (annotation.type === 'callout' && !data.nativeSourceRef && data.leaders?.length) {
    data.leaders = [{ ...data.leaders[0], ...points }, ...data.leaders.slice(1)];
  }
  return data;
}

function readZIndex(annotation: PdfAnnotation): number {
  return typeof annotation.data.zIndex === 'number' ? annotation.data.zIndex : 0;
}





function autoSizeRectForText(text: string, fontSize: number, rect: Rect, runs?: CalloutTextRun[]): Rect {
  if (runs) {
    const widths = [0];
    const sizes = [fontSize];
    for (const run of runs) {
      const size = run.fontSize ?? fontSize;
      for (const [index, line] of run.text.split('\n').entries()) {
        if (index) {
          widths.push(0);
          sizes.push(fontSize);
        }
        const row = widths.length - 1;
        widths[row] += line.length * size * 0.60;
        if (line.length) sizes[row] = Math.max(sizes[row], size);
      }
    }
    return {
      ...rect,
      width: Math.max(rect.width, Math.min(600, Math.round(Math.max(...widths) + 12))),
      height: Math.max(rect.height, Math.round(sizes.reduce((sum, size) => sum + size * 1.25, 8))),
    };
  }
  const lines = text.split('\n');
  const longest = lines.reduce((max, line) => Math.max(max, line.length), 0);
  const width = Math.max(rect.width, Math.min(600, Math.round(longest * (fontSize * 0.60) + 12)));
  const height = Math.max(rect.height, Math.round(lines.length * (fontSize * 1.25) + 8));
  return { ...rect, width, height };
}



function inkPathToSvgD(points: number[], scale: number): string {
  if (points.length < 4) return '';
  const pairs: string[] = [];
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i] * scale;
    const y = points[i + 1] * scale;
    pairs.push(i === 0 ? `M${x},${y}` : `L${x},${y}`);
  }
  return pairs.join(' ');
}





function readPoints(
  annotation: PdfAnnotation,
  fallback: number[] | null,
): number[] | null {
  if (annotation.data.coordinateSpace === 'page') {
    return null;
  }
  if (Array.isArray(annotation.data.points) && annotation.data.points.length === 4) {
    return [...(annotation.data.points as number[])];
  }
  return fallback ? [...fallback] : null;
}

function resizeLineLikeRect(
  oldRect: Rect,
  newRect: Rect,
  points: number[] | null,
): { rect: Rect; points: number[] | null } {
  if (!Array.isArray(points) || points.length !== 4) {
    return { rect: newRect, points: null };
  }

  const sx = newRect.width / Math.max(1, oldRect.width);
  const sy = newRect.height / Math.max(1, oldRect.height);
  const nextPoints = [
    points[0] * sx,
    points[1] * sy,
    points[2] * sx,
    points[3] * sy,
  ];

  return { rect: newRect, points: nextPoints };
}


/**
 * Merge span rects that are on the same line (same y ± half-height) into a
 * single wider rect per line. This avoids creating dozens of tiny per-word
 * annotations when the user highlights a long text run.
 */
function mergeAdjacentLineRects(rects: Rect[]): Rect[] {
  if (rects.length === 0) return [];

  // Sort by top then left
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
  const merged: Rect[] = [];
  let current = { ...sorted[0] };

  for (let i = 1; i < sorted.length; i++) {
    const r = sorted[i];
    const sameLine = Math.abs(r.y - current.y) < current.height * 0.6;
    const adjacent = r.x <= current.x + current.width + 4; // small gap tolerance

    if (sameLine && adjacent) {
      // Extend current rect to include this span
      const right = Math.max(current.x + current.width, r.x + r.width);
      const bottom = Math.max(current.y + current.height, r.y + r.height);
      current = {
        x: Math.min(current.x, r.x),
        y: Math.min(current.y, r.y),
        width: right - Math.min(current.x, r.x),
        height: bottom - Math.min(current.y, r.y),
      };
    } else {
      merged.push(current);
      current = { ...r };
    }
  }
  merged.push(current);
  return merged;
}

function unionRects(rects: Rect[]): Rect {
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
  };
}

function intersects(a: Rect, b: Rect): boolean {
  return !(
    a.x + a.width < b.x ||
    b.x + b.width < a.x ||
    a.y + a.height < b.y ||
    b.y + b.height < a.y
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
