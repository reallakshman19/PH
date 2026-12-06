import { MatchPropertiesControls } from './MatchPropertiesControls';
import { cancelMatchProperties } from '@/core/annotations/matchPropertiesController';
import { beginOcrAreaSelection } from '@/core/ocr/ocrWorkspaceActions';
import { EnggTools } from '@/components/shell/EnggTools';
import React from 'react';
import { createPortal } from 'react-dom';
import {
  MousePointer2, Hand, Expand, Maximize, AlignJustify, FileIcon, Columns2,
  Highlighter, UnderlineIcon, Strikethrough, Activity, MessageSquare, MessageCircle,
  MessageSquareDot, Stamp, Square, ScanText, Eye, EyeOff,
  PenTool, Type, Circle, Hexagon, Cloud, Minus, MoveRight, Ruler,
  MoreHorizontal, Copy, ClipboardPaste,
  Waypoints, Box, Pin,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useEditorStore } from '@/core/editor/store';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { useCanvasPresentation } from '@/core/cad-modeling/canvasPresentation';
import { useReviewStore } from '@/core/review/store';
import { useCalloutStore } from '@/core/callout/store';
import { isNativeAnnotationLoadPending } from '@/core/annotations/nativeIntegrity';
import { useAnnotationStore } from '@/core/annotations/store';
import {
  getAnnotationDefaultFields, setAnnotationToolKeepSelected, supportsAnnotationRepeat, useAnnotationToolPreferences,
} from '@/core/annotations/toolPreferences';
import { useEngineeringStore } from '@/core/engineering-workspace/store';
import { isToolDisabled, getToolDisabledReason } from '@/core/tool-policy/disabledTools';
import { resetInteractionState } from '@/core/editor/resetInteraction';
import { ToolbarOrganize } from '@/components/toolbar/ToolbarOrganize';
import { ToolbarFile } from '@/components/toolbar/ToolbarFile';
import { WriterV2ToolbarControls } from '@/components/writer-v2/WriterV2ToolbarControls';
import { AutomateRibbonControls } from '@/components/shell/AutomateRibbonControls';
import type { ActiveTool } from '@/core/editor/types';
import { useIsMobile } from '@/hooks/useIsMobile';
import { ScaleCalibrationDialog } from '@/components/dialogs/ScaleCalibrationDialog';
import {
  applyPageScaleCalibration,
  detectDefaultRescaleGeometry,
} from '@/core/annotations/scaleController';
import { resolvePageDisplayCalibration } from '@/core/annotations/calibration';

// Primitive building blocks
const CtxLabel: React.FC<{ children: React.ReactNode; first?: boolean }> = ({ children, first }) => {
  const isMobile = useIsMobile();
  if (isMobile) return null;
  return (
    <span
      className={[
        'text-[9.5px] font-semibold tracking-[0.6px] uppercase text-slate-400 dark:text-slate-500 whitespace-nowrap select-none shrink-0',
        first ? 'pl-0.5 pr-1' : 'pl-2 pr-1',
      ].join(' ')}
    >
      {children}
    </span>
  );
};

const CtxSep: React.FC = () => {
  const isMobile = useIsMobile();
  if (isMobile) return null;
  return (
    <div className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-1 shrink-0" />
  );
};

interface CtxBtnProps {
  icon: React.ComponentType<{ className?: string }>;
  label?: string;
  active?: boolean;
  danger?: boolean;
  ai?: boolean;
  disabled?: boolean;
  title?: string;
  onClick?: () => void;
  iconOnly?: boolean;
  pressed?: boolean;
}

const CtxBtn: React.FC<CtxBtnProps> = ({
  icon: Icon,
  label,
  active,
  danger,
  ai,
  disabled,
  title,
  onClick,
  iconOnly,
  pressed,
}) => {
  const isMobile = useIsMobile();

  const base = isMobile && iconOnly
    ? 'flex items-center justify-center h-8 w-8 rounded-md whitespace-nowrap cursor-pointer border-none shrink-0 transition-all'
    : 'flex items-center gap-1 h-6 px-1.5 rounded-sm text-[11.5px] whitespace-nowrap cursor-pointer border-none shrink-0 transition-all';

  let cls = base;
  if (disabled) {
    cls += ' opacity-40 pointer-events-none text-slate-500 dark:text-slate-400';
  } else if (active && ai) {
    cls += ' bg-purple-100 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400';
  } else if (active) {
    cls += ' bg-blue-100 dark:bg-blue-950/40 text-blue-600 dark:text-blue-500';
  } else if (danger) {
    cls += ' text-slate-600 dark:text-slate-300 hover:bg-red-50 dark:hover:bg-red-950/30 hover:text-red-600 dark:hover:text-red-400 bg-transparent';
  } else {
    cls += ' text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 bg-transparent';
  }

  const iconSizeClass = isMobile && iconOnly ? 'w-[18px] h-[18px]' : 'w-[13px] h-[13px]';

  return (
    <button
      type="button"
      className={cls}
      title={title ?? label}
      aria-pressed={pressed}
      onClick={onClick}
      onMouseDown={(e) => e.preventDefault()}
      disabled={disabled}
    >
      <Icon className={[iconSizeClass, 'shrink-0'].join(' ')} />
      {!iconOnly && label && <span>{label}</span>}
    </button>
  );
};

const KeepAnnotationTool: React.FC = () => {
  const tool = useEditorStore((state) => state.activeTool);
  const documentKey = useSessionStore((state) => state.documentKey);
  const traceOwner = useEngineeringStore((state) => state.traceOwner);
  const storage = useAnnotationToolPreferences((state) => state.storage);
  const keep = useAnnotationToolPreferences((state) => (
    supportsAnnotationRepeat(tool) && state.tools[tool]?.keepSelected === true
  ));
  if (!documentKey || !supportsAnnotationRepeat(tool) || (tool === 'perimeter-takeoff' && traceOwner)) return null;

  return (
    <div className="sticky left-0 z-10 flex shrink-0 items-center bg-white dark:bg-slate-900">
      <CtxBtn icon={MousePointer2} label="Select" title="Stop placing annotations (Esc)" onClick={resetInteractionState} />
      <CtxBtn
        icon={Pin}
        label="Keep tool selected"
        title={storage === 'session-only' ? 'Keep tool selected for this session' : 'Repeat placement with this tool'}
        active={keep}
        pressed={keep}
        disabled={storage === 'loading'}
        onClick={() => {
          const selected = useAnnotationToolPreferences.getState().tools[tool]?.keepSelected === true;
          void setAnnotationToolKeepSelected(tool, !selected);
        }}
      />
      {storage === 'session-only' && <span className="px-1 text-xs whitespace-nowrap text-slate-500" role="status">Session only</span>}
      <CtxSep />
    </div>
  );
};

function useSelectionSupportsFill(): boolean {
  return useAnnotationStore((state) => state.selectedAnnotationIds.length > 0
    && state.selectedAnnotationIds.every((id) => {
      const annotation = state.annotations.find((item) => item.id === id);
      if (!annotation || annotation.type === 'highlight') return false;
      const fields = getAnnotationDefaultFields(annotation.type);
      return fields.includes('backgroundColor') && fields.includes('opacity');
    }));
}

// ── Mode sections ────────────────────────────────────────────────────────────

const FileSection: React.FC = () => (
  <div className="flex items-center h-full">
    <CtxLabel first>Document</CtxLabel>
    <ToolbarFile />
  </div>
);

const ViewSection: React.FC = () => {
  const { activeTool, setActiveTool } = useEditorStore(useShallow((state) => ({
    activeTool: state.activeTool,
    setActiveTool: state.setActiveTool,
  })));
  const hasPdf = useSessionStore((state) => Boolean(state.workingBytes && state.pageCount > 0));
  const { viewState, setFitMode, setViewMode } = useSessionStore(useShallow((state) => ({
    viewState: state.viewState,
    setFitMode: state.setFitMode,
    setViewMode: state.setViewMode,
  })));

  return (
    <>
      <CtxLabel first>Navigate</CtxLabel>
      <CtxBtn icon={MousePointer2} label="Select" active={activeTool === 'select'} onClick={() => resetInteractionState()} />
      <CtxBtn icon={Hand} label="Pan" active={activeTool === 'hand'} disabled={!hasPdf} title={hasPdf ? 'Pan document' : 'Open a PDF to pan'} onClick={() => setActiveTool('hand')} />
      <CtxSep />
      <CtxLabel>Fit</CtxLabel>
      <CtxBtn icon={Expand} label="Width" active={viewState.fitMode === 'width'} disabled={!hasPdf} title={hasPdf ? 'Fit page width' : 'Open a PDF to fit width'} onClick={() => setFitMode('width')} />
      <CtxBtn icon={Maximize} label="Page" active={viewState.fitMode === 'page'} disabled={!hasPdf} title={hasPdf ? 'Fit whole page' : 'Open a PDF to fit page'} onClick={() => setFitMode('page')} />
      <CtxSep />
      <CtxLabel>Layout</CtxLabel>
      <CtxBtn icon={AlignJustify} label="Continuous" active={viewState.viewMode === 'continuous'} disabled={!hasPdf} title={hasPdf ? 'Continuous vertical scroll' : 'Open a PDF first'} onClick={() => setViewMode('continuous')} />
      <CtxBtn icon={FileIcon} label="Single" active={viewState.viewMode === 'single'} disabled={!hasPdf} title={hasPdf ? 'Single page view' : 'Open a PDF first'} onClick={() => setViewMode('single')} />
      <CtxBtn icon={Columns2} label="Two-Page" active={viewState.viewMode === 'two-page'} disabled={!hasPdf} title={hasPdf ? 'Side-by-side two-page view' : 'Open a PDF first'} onClick={() => setViewMode('two-page')} />
    </>
  );
};

const ANNOTATE_MORE_TOOLS: Array<{
  id: ActiveTool | 'ocr-region';
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  description: string;
}> = [
  { id: 'underline', label: 'Underline', icon: UnderlineIcon, description: 'Underline selected text' },
  { id: 'strikeout', label: 'Strikeout', icon: Strikethrough, description: 'Strike through selected text' },
  { id: 'squiggly', label: 'Squiggly', icon: Activity, description: 'Add a squiggly underline' },
  { id: 'redaction', label: 'Visual Mask', icon: Square, description: 'Cover content visually; not secure redaction' },
  { id: 'ocr-region', label: 'OCR Area', icon: ScanText, description: 'Recognize a selected page region' },
];

const ScaleCalibrationButton: React.FC = () => {
  const [open, setOpen] = React.useState(false);
  const currentPage = useSessionStore((state) => state.viewState.currentPage);
  const totalPages = useSessionStore((state) => state.pageCount || 1);
  const { annotations, pageCalibrations } = useAnnotationStore(
    useShallow((s) => ({
      annotations: s.annotations,
      pageCalibrations: s.pageCalibrations,
    })),
  );

  const currentCal = resolvePageDisplayCalibration(
    pageCalibrations[currentPage],
    annotations,
    currentPage,
  );

  return (
    <>
      <CtxBtn
        icon={Ruler}
        label="Scale"
        title="Calibrate CAD drawing scale ratio"
        onClick={() => setOpen(true)}
      />
      {open && (
        <ScaleCalibrationDialog
          isOpen={open}
          currentPage={currentPage}
          totalDocumentPages={totalPages}
          currentCalibration={currentCal}
          defaultRescaleGeometry={detectDefaultRescaleGeometry(currentPage)}
          onClose={() => setOpen(false)}
          onApplyWithMode={(cal, scope, opts) => applyPageScaleCalibration(currentPage, cal, scope, opts)}
        />
      )}
    </>
  );
};

const AnnotateSection: React.FC = () => {
  const { activeTool, setActiveTool } = useEditorStore(useShallow((state) => ({
    activeTool: state.activeTool,
    setActiveTool: state.setActiveTool,
  })));
  const { setActiveTool: setCalloutActiveTool, activeTool: calloutActiveTool } = useCalloutStore();
  const { hideResolved, setHideResolved } = useReviewStore(useShallow((state) => ({
    hideResolved: state.hideResolved,
    setHideResolved: state.setHideResolved,
  })));
  const {
    selectedAnnotationIds,
    clipboard,
    clipboardDocumentKey,
    copySelection,
    pasteClipboard,
    updateStyleForSelection,
  } = useAnnotationStore(useShallow((state) => ({
    selectedAnnotationIds: state.selectedAnnotationIds,
    clipboard: state.clipboard,
    clipboardDocumentKey: state.clipboardDocumentKey,
    copySelection: state.copySelection,
    pasteClipboard: state.pasteClipboard,
    updateStyleForSelection: state.updateStyleForSelection,
  })));
  const currentPage = useSessionStore((state) => state.viewState.currentPage);
  const documentKey = useSessionStore((state) => state.documentKey);
  const showFill = useSelectionSupportsFill();
  const loadingOriginalAnnotations = useAnnotationStore((state) =>
    isNativeAnnotationLoadPending(state.nativeIntegrity, documentKey));
  const [moreOpen, setMoreOpen] = React.useState(false);
  const moreRef = React.useRef<HTMLDivElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const [menuPosition, setMenuPosition] = React.useState({ top: 0, left: 0, maxHeight: 0 });

  const handleToolClick = (tool: ActiveTool) => {
    if (loadingOriginalAnnotations || isToolDisabled(tool)) return;
    cancelMatchProperties();
    setCalloutActiveTool('select');
    setActiveTool(activeTool === tool ? 'select' : tool);
    setMoreOpen(false);
  };

  const handleOcrClick = () => {
    cancelMatchProperties();
    if (calloutActiveTool === 'ocr-region') {
      setCalloutActiveTool('select');
    } else if (documentKey) {
      beginOcrAreaSelection(documentKey);
    }
    setMoreOpen(false);
  };

  React.useLayoutEffect(() => {
    if (!moreOpen || !moreRef.current) return;
    const reposition = () => {
      const rect = moreRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(238, window.innerWidth - 16);
      const below = Math.max(0, window.innerHeight - rect.bottom - 12);
      const above = Math.max(0, rect.top - 12);
      const height = Math.min(menuRef.current?.scrollHeight ?? 440, Math.max(below, above));
      const opensAbove = below < Math.min(280, height) && above > below;
      setMenuPosition({
        top: opensAbove ? Math.max(8, rect.top - height - 4) : rect.bottom + 4,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        maxHeight: opensAbove ? above : below,
      });
    };
    reposition();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [moreOpen]);

  React.useEffect(() => {
    if (!moreOpen) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (moreRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setMoreOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreOpen(false);
        moreRef.current?.querySelector('button')?.focus();
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  const secondaryActive =
    calloutActiveTool === 'ocr-region'
    || ANNOTATE_MORE_TOOLS.some((item) => item.id !== 'ocr-region' && item.id === activeTool);

  return (
    <>
      <CtxLabel first>Review</CtxLabel>
      <CtxBtn
        icon={Highlighter}
        label="Highlight"
        disabled={loadingOriginalAnnotations}
        active={activeTool === 'highlight'}
        onClick={() => handleToolClick('highlight')}
      />
      <CtxBtn
        icon={MessageCircle}
        label="Comment"
        disabled={loadingOriginalAnnotations}
        active={activeTool === 'comment'}
        onClick={() => handleToolClick('comment')}
      />
      <CtxBtn
        icon={MessageSquare}
        label="Sticky Note"
        title="Place a compact note on the page"
        disabled={loadingOriginalAnnotations}
        active={activeTool === 'sticky-note'}
        onClick={() => handleToolClick('sticky-note')}
      />
      <CtxBtn
        icon={MessageSquareDot}
        label="Callout"
        disabled={loadingOriginalAnnotations}
        active={activeTool === 'callout'}
        onClick={() => handleToolClick('callout')}
      />
      <CtxBtn
        icon={Stamp}
        label="Stamp"
        disabled={loadingOriginalAnnotations}
        active={activeTool === 'stamp'}
        onClick={() => handleToolClick('stamp')}
      />
      <CtxBtn icon={Copy} label="Copy annotation" disabled={loadingOriginalAnnotations || selectedAnnotationIds.length === 0} onClick={copySelection} />
      <CtxBtn icon={ClipboardPaste} label="Paste annotation" disabled={loadingOriginalAnnotations || clipboard.length === 0 || clipboardDocumentKey !== documentKey} onClick={() => pasteClipboard(currentPage)} />

      {!loadingOriginalAnnotations && showFill && (
        <>
          <CtxSep />
          <CtxLabel>Fill</CtxLabel>
          <div className="flex items-center gap-1">
            <button
              type="button"
              title="Set background solid (100% opaque)"
              onClick={() => updateStyleForSelection({ backgroundColor: '#ffffff', opacity: 1 })}
              className="flex items-center h-6 px-1.5 rounded-sm text-[11px] font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors"
            >
              Solid
            </button>
            <button
              type="button"
              title="Set background translucent (50% wash)"
              onClick={() => updateStyleForSelection({ backgroundColor: '#ffffff', opacity: 0.5 })}
              className="flex items-center h-6 px-1.5 rounded-sm text-[11px] font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors"
            >
              Translucent
            </button>
            <button
              type="button"
              title="Set no background (transparent)"
              onClick={() => updateStyleForSelection({ backgroundColor: 'transparent' })}
              className="flex items-center h-6 px-1.5 rounded-sm text-[11px] font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors"
            >
              No BG
            </button>
          </div>
        </>
      )}

      <div ref={moreRef} className="relative shrink-0">
        <CtxBtn
          icon={MoreHorizontal}
          label="More"
          active={secondaryActive || moreOpen}
          title="More annotation tools"
          onClick={() => setMoreOpen((open) => !open)}
        />
      </div>

      {moreOpen && createPortal(
        <div
          ref={menuRef}
          data-annotate-more-menu="true"
          role="menu"
          aria-label="More annotation tools"
          className="fixed z-[10000] w-[238px] max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-xl dark:border-slate-700 dark:bg-slate-900"
          style={menuPosition}
        >
          {ANNOTATE_MORE_TOOLS.map((item) => {
            const Icon = item.icon;
            const isOcr = item.id === 'ocr-region';
            const active = isOcr
              ? calloutActiveTool === 'ocr-region'
              : activeTool === item.id;
            const disabled = !isOcr && (loadingOriginalAnnotations || isToolDisabled(item.id as ActiveTool));
            const disabledReason = isOcr ? null
              : loadingOriginalAnnotations ? 'Wait for the original PDF annotations to load'
                : getToolDisabledReason(item.id as ActiveTool);

            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                disabled={disabled}
                title={disabledReason ?? item.description}
                onClick={() => {
                  if (isOcr) handleOcrClick();
                  else handleToolClick(item.id as ActiveTool);
                }}
                className={[
                  'flex w-full items-start gap-2.5 px-3 py-2 text-left transition-colors',
                  disabled
                    ? 'cursor-not-allowed opacity-40'
                    : active
                      ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300'
                      : 'text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800',
                ].join(' ')}
              >
                <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{item.label}</span>
                  <span className="block text-[10px] leading-4 text-slate-500 dark:text-slate-400">
                    {disabledReason ?? item.description}
                  </span>
                </span>
              </button>
            );
          })}
        </div>,
        document.body,
      )}

      <CtxSep />
      <CtxLabel>Visibility</CtxLabel>
      <CtxBtn
        icon={hideResolved ? EyeOff : Eye}
        label={hideResolved ? 'Show resolved' : 'Hide resolved'}
        active={hideResolved}
        onClick={() => setHideResolved(!hideResolved)}
      />
      <CtxSep />
      <CtxLabel>Scale</CtxLabel>
      <ScaleCalibrationButton />
    </>
  );
};

const DrawSection: React.FC = () => {
  const generation = useSessionStore(getDocumentSessionGeneration);
  const hasPdf = useSessionStore((state) => (state.pageCount ?? 0) > 0);
  const canvasVisible = useCanvasPresentation((state) => state.visible && state.generation === generation);

  const { activeTool, setActiveTool } = useEditorStore(useShallow((state) => ({
    activeTool: state.activeTool,
    setActiveTool: state.setActiveTool,
  })));
  const { setActiveTool: setCalloutActiveTool } = useCalloutStore();
  const updateStyleForSelection = useAnnotationStore((state) => state.updateStyleForSelection);
  const showFill = useSelectionSupportsFill();

  const handleToolClick = (tool: ActiveTool) => {
    if (isToolDisabled(tool)) return;
    cancelMatchProperties();
    setCalloutActiveTool('select');
    setActiveTool(activeTool === tool ? 'select' : tool);
  };

  return (
    <>
      <button
        type="button"
        className="inline-flex h-7 items-center gap-1 rounded px-2 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-40 aria-pressed:bg-blue-100 dark:text-slate-200 dark:hover:bg-slate-800 dark:aria-pressed:bg-blue-950"
        title={canvasVisible ? 'Hide 3D Canvas' : 'Show 3D Canvas'}
        aria-label={canvasVisible ? 'Hide 3D Canvas' : 'Show 3D Canvas'}
        aria-pressed={canvasVisible}
        disabled={!hasPdf}
        onClick={() => {
          const canvas = useCanvasPresentation.getState();
          if (canvasVisible) canvas.close();
          else canvas.open();
        }}
      >
        <Box className="h-4 w-4 shrink-0" aria-hidden="true" />
        Canvas
      </button>
      <CtxSep />
      <CtxLabel>Ink</CtxLabel>
      <CtxBtn icon={PenTool} label="Ink" active={activeTool === 'ink'} onClick={() => handleToolClick('ink')} />
      <CtxBtn icon={Type} label="Text Box" active={activeTool === 'textbox'} disabled={isToolDisabled('textbox')} title={getToolDisabledReason('textbox') ?? 'Text Box'} onClick={() => handleToolClick('textbox')} />
      <CtxSep />
      <CtxLabel>Shapes</CtxLabel>
      <CtxBtn icon={Square} label="Rectangle" active={activeTool === 'shape-rect'} onClick={() => handleToolClick('shape-rect')} />
      <CtxBtn icon={Circle} label="Ellipse" active={activeTool === 'shape-ellipse'} onClick={() => handleToolClick('shape-ellipse')} />
      <CtxBtn icon={Hexagon} label="Polygon" active={activeTool === 'shape-polygon'} onClick={() => handleToolClick('shape-polygon')} />
      <CtxBtn icon={Cloud} label="Cloud" active={activeTool === 'shape-cloud'} onClick={() => handleToolClick('shape-cloud')} />
      <CtxSep />
      <CtxLabel>Lines</CtxLabel>
      <CtxBtn icon={Minus} label="Line" active={activeTool === 'line'} onClick={() => handleToolClick('line')} />
      <CtxBtn icon={MoveRight} label="Arrow" active={activeTool === 'arrow'} onClick={() => handleToolClick('arrow')} />
      <CtxBtn icon={Waypoints} label="Polyline" title="Trace a pipe run or polyline" active={activeTool === 'perimeter-takeoff'} onClick={() => handleToolClick('perimeter-takeoff')} />
      {showFill && (
        <>
          <CtxSep />
          <CtxLabel>Fill</CtxLabel>
          <div className="flex items-center gap-1">
            <button
              type="button"
              title="Set background solid (100% opaque)"
              onClick={() => updateStyleForSelection({ backgroundColor: '#ffffff', opacity: 1 })}
              className="flex items-center h-6 px-1.5 rounded-sm text-[11px] font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors"
            >
              Solid
            </button>
            <button
              type="button"
              title="Set background translucent (50% wash)"
              onClick={() => updateStyleForSelection({ backgroundColor: '#ffffff', opacity: 0.5 })}
              className="flex items-center h-6 px-1.5 rounded-sm text-[11px] font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors"
            >
              Translucent
            </button>
            <button
              type="button"
              title="Set no background (transparent)"
              onClick={() => updateStyleForSelection({ backgroundColor: 'transparent' })}
              className="flex items-center h-6 px-1.5 rounded-sm text-[11px] font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors"
            >
              No BG
            </button>
          </div>
        </>
      )}
      <CtxSep />
      <CtxLabel>Scale</CtxLabel>
      <ScaleCalibrationButton />
    </>
  );
};

const WriteSection: React.FC = () => (
  <div className="flex items-center h-full gap-2">
    <CtxLabel first>Writer Tools</CtxLabel>
    <WriterV2ToolbarControls />
  </div>
);

const OrganizeSection: React.FC = () => (
  <div className="flex items-center h-full">
    <ToolbarOrganize />
  </div>
);

const GenerateSection: React.FC = () => (
  <div className="flex items-center h-full">
    <AutomateRibbonControls />
  </div>
);

// ── CtxBar shell ─────────────────────────────────────────────────────────────

export const CtxBar: React.FC = () => {
  const { activeMode } = useEditorStore(useShallow((state) => ({
    activeMode: state.activeMode,
  })));
  const isMobile = useIsMobile();

  return (
    <div
      className={[
        "flex items-center shrink-0 px-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        activeMode === 'engg' ? (isMobile ? "min-h-12" : "min-h-[34px]") : isMobile ? "h-10 min-h-10" : "h-[34px] min-h-[34px]"
      ].join(" ")}
    >
      {activeMode === 'file' && <FileSection />}
      {activeMode === 'view' && <ViewSection />}
      {activeMode === 'annotate' && <><KeepAnnotationTool /><MatchPropertiesControls /><CtxSep /><AnnotateSection /></>}
      {activeMode === 'draw' && <><KeepAnnotationTool /><MatchPropertiesControls /><CtxSep /><DrawSection /></>}
      {activeMode === 'write' && <WriteSection />}
      {activeMode === 'organize' && <OrganizeSection />}
      {activeMode === 'engg' && <EnggTools mobile={isMobile} />}
      {activeMode === 'generate' && <GenerateSection />}
    </div>
  );
};
