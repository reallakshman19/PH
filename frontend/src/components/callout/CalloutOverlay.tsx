import React, { useCallback, useState } from 'react';
import { useCalloutStore } from '../../core/callout/store';
import { CalloutElementNode } from './CalloutElementNode';
import type { PlacedElement } from '../../core/callout/types';
import { CalloutSnapGuides } from './CalloutSnapGuides';
import type { SnapGuide } from '../../core/callout/geometry';
import { useToastStore } from '../../core/toast/store';
import { useOcrStore } from '@/core/ocr/ocrStore';
import type { OcrRegionExportMark, OcrRegionMode } from '@/core/ocr/ocrRegionModel';
import {
  pdfRectToViewportSelection,
  viewportSelectionToPdfRect,
  type OcrPdfViewport,
} from '@/core/ocr/ocrViewportGeometry';
import { revealOcrWorkspace } from '@/core/ocr/ocrWorkspaceActions';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useSessionStore } from '@/core/session/store';

interface Props {
  pageNumber:     number;
  scale:          number;
  pageDimensions: { width: number; height: number } | null;
  ocrViewport: OcrPdfViewport | null;
}

function nextId(): string {
  return `wel-${crypto.randomUUID()}`;
}

function isCalloutPlacementTool(tool: string): boolean {
  return tool === 'place-text' || tool === 'place-image' || tool === 'place-table';
}

/**
 * Transparent overlay above the PDF canvas for one page.
 *
 * Behaviour:
 * - Interaction layer captures pointer events only for placement/OCR/marquee.
 * - Element layer keeps callout nodes interactive while preserving pass-through
 *   to the base workspace when no capture mode is active.
 *
 * z-index: 10 (above canvas z-0, below annotations z-20).
 */
export const CalloutOverlay: React.FC<Props> = ({ pageNumber, scale, pageDimensions, ocrViewport }) => {
  const { elements, activeTool, pendingOcrRegion, addElement, setActiveTool, setPendingOcrRegion, setSelectedId, setSelection, clearSelection, toggleSelection } =
    useCalloutStore();

  const pageElements = elements
    .filter(e => e.pageNumber === pageNumber)
    .sort((a, b) => a.zIndex - b.zIndex);

  const addToast = useToastStore(s => s.addToast);
  const documentKey = useSessionStore((state) => state.documentKey);
  const ocrDocumentFingerprint = useOcrStore((state) => state.documentFingerprint);
  const addOcrRegion = useOcrStore((state) => state.addOcrRegion);
  const focusOcrTarget = useOcrStore((state) => state.focusOcrTarget);
  const mobile = useIsMobile();
  const currentPage = useSessionStore(state=>state.viewState.currentPage);

  // Marquee selection state
  const [marqueeStart, setMarqueeStart] = useState<{ x: number, y: number } | null>(null);
  const [marqueeCurrent, setMarqueeCurrent] = useState<{ x: number, y: number } | null>(null);
  const pendingOcrRect = pendingOcrRegion?.pageNumber === pageNumber ? pendingOcrRegion.rect : null;

  // Snap guides state (passed down from store or managed locally during drag)
  // To keep it simple, CalloutElementNode will push active guides up via a custom event or callback,
  // but an easier React way is lifting state up, or we can just render the guides inside the overlay
  // by observing a small local state since drag updates happen very fast.
  const [activeGuides, setActiveGuides] = useState<SnapGuide[]>([]);

  // Track shift key for enabling marquee selection
  const [isShiftDown, setIsShiftDown] = useState(false);

  const isPlacing = activeTool !== 'select';
  const isPlacementTool = isCalloutPlacementTool(activeTool);
  const isOcr = activeTool === 'ocr-region';
  const isCalloutCaptureMode = isPlacementTool || isOcr || isShiftDown;

  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => { if (e.key === 'Shift') setIsShiftDown(true); };
    const handleKeyUp = (e: KeyboardEvent) => { if (e.key === 'Shift') setIsShiftDown(false); };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    // If not select tool or OCR tool, allow click handling to process
    if (isPlacing && !isOcr) return;

    // Only capture if clicking directly on the overlay, not on a child CalloutElementNode
    if (e.target !== e.currentTarget || (isOcr && e.pointerType==='touch' && !e.isPrimary)) return;

    // Clear selection if we click empty space (unless holding modifier)
    if (!e.metaKey && !e.ctrlKey) {
      clearSelection();
    }

    e.currentTarget.setPointerCapture?.(e.pointerId);

    const rect = e.currentTarget.getBoundingClientRect();
    const screenX = e.clientX - rect.left;
    const screenY = e.clientY - rect.top;

    setMarqueeStart({ x: screenX, y: screenY });
    setMarqueeCurrent({ x: screenX, y: screenY });
  }, [isPlacing, isOcr, clearSelection]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!marqueeStart) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const screenX = e.clientX - rect.left;
    const screenY = e.clientY - rect.top;

    setMarqueeCurrent({ x: screenX, y: screenY });
  }, [marqueeStart]);

  const handlePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!marqueeStart || !marqueeCurrent) return;

    e.currentTarget.releasePointerCapture?.(e.pointerId);

    // If it was just a tiny click movement, don't trigger selection box logic
    const dx = Math.abs(marqueeCurrent.x - marqueeStart.x);
    const dy = Math.abs(marqueeCurrent.y - marqueeStart.y);

    if (dx > 5 || dy > 5) {
       // Convert screen marquee to PDF space rect
       const left = Math.min(marqueeStart.x, marqueeCurrent.x) / scale;
       const right = Math.max(marqueeStart.x, marqueeCurrent.x) / scale;
       const top = Math.min(marqueeStart.y, marqueeCurrent.y) / scale;
       const bottom = Math.max(marqueeStart.y, marqueeCurrent.y) / scale;

       if (isOcr) {
         // PageViewport is the coordinate authority. Its inverse preserves
         // PDF rotation and CropBox origins; /scale and Y-flip do not.
         if (!ocrViewport) {
           addToast({
             type: 'error',
             title: 'OCR Area Not Saved',
             message: 'The PDF page viewport is not ready. Please select the area again.',
           });
         } else {
           setPendingOcrRegion({
             pageNumber,
             rect: viewportSelectionToPdfRect(ocrViewport, {
               x: Math.min(marqueeStart.x, marqueeCurrent.x),
               y: Math.min(marqueeStart.y, marqueeCurrent.y),
               width: Math.abs(marqueeCurrent.x - marqueeStart.x),
               height: Math.abs(marqueeCurrent.y - marqueeStart.y),
             }),
           });
         }
         setActiveTool('select');
       } else {
         // Find all elements completely or partially inside the box
         const hits = pageElements.filter(el => {
           const elRight = el.x + el.width;
           const elBottom = el.y + el.height;
           // standard AABB intersection
           return !(
              right < el.x ||
              left > elRight ||
              bottom < el.y ||
              top > elBottom
           );
         }).map(el => el.id);

         if (hits.length > 0) {
           if (e.metaKey || e.ctrlKey) {
              hits.forEach(toggleSelection);
           } else {
              setSelection(hits);
           }
         }
       }
    }

    setMarqueeStart(null);
    setMarqueeCurrent(null);
  }, [marqueeStart, marqueeCurrent, pageElements, pageNumber, scale, setSelection, toggleSelection, isOcr, setActiveTool, setPendingOcrRegion, ocrViewport, addToast]);

  const handleOverlayClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      // If we are selecting or using OCR, we already handled clicks via pointer down/up
      if (!isPlacing || isOcr || !pageDimensions) return;

      // Prevent event from reaching annotation layer
      e.stopPropagation();

      // Convert screen coords to PDF space
      const rect = e.currentTarget.getBoundingClientRect();
      const screenX = e.clientX - rect.left;
      const screenY = e.clientY - rect.top;
      const pdfX = screenX / scale;
      const pdfY = screenY / scale;

      const typeMap = {
        'place-text':  'rich-text',
        'place-image': 'image',
        'place-table': 'table',
      } as const;

      const elementType = typeMap[activeTool as keyof typeof typeMap];
      if (!elementType) return;

      const newElement: PlacedElement = {
        id:         nextId(),
        type:       elementType,
        pageNumber,
        x:          pdfX,
        y:          pdfY,
        width:      200 / scale,   // default 200px screen → PDF space
        height:     80  / scale,
        content:    elementType === 'table'
                      ? JSON.stringify({
                          columns: [{ id: 'col-1' }, { id: 'col-2' }],
                          rows: [
                            { id: 'r-head', cells: [{ id: 'c-h1', text: 'Col 1' }, { id: 'c-h2', text: 'Col 2' }] },
                            { id: 'r-1', cells: [{ id: 'c-1-1', text: '' }, { id: 'c-1-2', text: '' }] }
                          ],
                          style: { borderColor: '#d1d5db', headerBg: '#f1f5f9' }
                        })
                      : '',
        styles:     {},
        zIndex:     elements.length,
        locked:     false,
      };

      addElement(newElement);
      setSelectedId(newElement.id);
      setActiveTool('select');   // return to select after placement
    },
    [isPlacing, isOcr, pageDimensions, scale, activeTool, elements.length, pageNumber, addElement, setActiveTool, setSelectedId],
  );

  const commitOcrRegion = (mode: OcrRegionMode, exportMark?: OcrRegionExportMark) => {
    if (!pendingOcrRect) return;

    const fingerprint = documentKey ?? ocrDocumentFingerprint;
    if (!fingerprint) {
      addToast({
        type: 'error',
        title: 'OCR Area Not Saved',
        message: 'Open OCR for this document before creating a review area.',
      });
      setPendingOcrRegion(null);
      return;
    }

    const region = addOcrRegion({
      id: `ocr-region-${crypto.randomUUID()}`,
      documentFingerprint: fingerprint,
      pageIndex: pageNumber - 1,
      bbox: pendingOcrRect,
      mode,
      ...(exportMark ? { exportMark } : {}),
      ...(exportMark === 'equation' ? { latexConfirmed: false } : {}),
      geometryProvenance: 'pdf-user-space-v2',
    });

    if (!region) {
      addToast({
        type: 'error',
        title: 'OCR Area Not Saved',
        message: 'The selected area could not be added to OCR review.',
      });
      return;
    }

    const markLabel = exportMark ?? mode;
    focusOcrTarget({
      documentFingerprint: fingerprint,
      pageIndex: region.pageIndex,
      bbox: region.bbox,
      targetId: region.id,
      source: 'region',
      label: `OCR ${markLabel} area`,
    });
    revealOcrWorkspace(mobile);
    setPendingOcrRegion(null);
    // The mobile drawer already hands off to the area, so no toast should
    // cover the bottom navigation as the user returns to the PDF.
    if (!mobile) addToast({
      type: 'success',
      title: 'OCR Area Added',
      message: `Added page ${pageNumber} as a ${markLabel} OCR area.`,
    });
  };

  if (!pageDimensions) return null;

  const pendingOcrViewportRect = pendingOcrRect && ocrViewport
    ? pdfRectToViewportSelection(ocrViewport, pendingOcrRect)
    : null;

  const captureLayerEnabled = isCalloutCaptureMode;
  const captureCursor = isCalloutCaptureMode ? 'crosshair' : 'default';

  return (
    <div
      style={{
        position:      'absolute',
        top:           0,
        left:          0,
        width:         pageDimensions.width,
        height:        pageDimensions.height,
        zIndex:        10,
        pointerEvents: 'none',
        overflow:      'visible',
      }}
    >
      {isOcr && currentPage===pageNumber && <div
        className="pointer-events-none absolute inset-x-0 top-1 z-20 flex justify-center px-2">
        <div className="flex max-w-full flex-wrap items-center gap-2 rounded-lg border border-sky-300 bg-white px-2 py-1 text-xs text-slate-800 shadow dark:bg-slate-900 dark:text-slate-100">
          <span role="status">Drag on the PDF to mark an OCR area.</span>
          <button type="button" className="pointer-events-auto rounded border px-2 py-1"
            onClick={()=>{setActiveTool('select');setPendingOcrRegion(null);setMarqueeStart(null);setMarqueeCurrent(null);}}>
            Cancel area selection
          </button>
        </div>
      </div>}
      <div
        data-testid="writer-overlay-capture"
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: captureLayerEnabled ? 'all' : 'none',
          cursor: captureCursor,
          touchAction: isOcr ? 'none' : undefined,
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={()=>{setMarqueeStart(null);setMarqueeCurrent(null);}}
        onClick={handleOverlayClick}
      >
        {/* Grid hint when in placement mode */}
        {isPlacing && (
          <svg
            style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', opacity: 0.08, pointerEvents: 'none' }}
            width={pageDimensions.width}
            height={pageDimensions.height}
          >
            {/* 20px vertical lines */}
            {Array.from({ length: Math.ceil((pageDimensions.width) / 20) }, (_, i) => (
              <line key={`v${i}`} x1={i * 20} y1={0} x2={i * 20} y2={pageDimensions.height} stroke="currentColor" strokeWidth={0.5} />
            ))}
            {/* 20px horizontal lines */}
            {Array.from({ length: Math.ceil((pageDimensions.height) / 20) }, (_, i) => (
              <line key={`h${i}`} x1={0} y1={i * 20} x2={pageDimensions.width} y2={i * 20} stroke="currentColor" strokeWidth={0.5} />
            ))}
          </svg>
        )}

        {marqueeStart && marqueeCurrent && (
           <div
             className="absolute pointer-events-none border border-blue-500 bg-blue-200/20"
             style={{
                left: Math.min(marqueeStart.x, marqueeCurrent.x),
                top: Math.min(marqueeStart.y, marqueeCurrent.y),
                width: Math.abs(marqueeCurrent.x - marqueeStart.x),
                height: Math.abs(marqueeCurrent.y - marqueeStart.y),
             }}
           />
        )}
      </div>

      {pendingOcrRect && pendingOcrViewportRect && (
        <>
          <div
            className="absolute border-2 border-blue-500 bg-blue-500/10 pointer-events-none"
            style={{
              left: pendingOcrViewportRect.x,
              top: pendingOcrViewportRect.y,
              width: pendingOcrViewportRect.width,
              height: pendingOcrViewportRect.height,
              zIndex: 18,
            }}
            data-testid="ocr-document-region-pending"
          />
          <div
            className="absolute z-20 flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 shadow-xl dark:border-slate-700 dark:bg-slate-900"
            style={{
              left: mobile ? 8 : Math.max(4, pendingOcrViewportRect.x),
              width: mobile ? 'min(22rem, calc(100vw - 24px))' : undefined,
              top: Math.max(4, pendingOcrViewportRect.y - 38),
              pointerEvents: 'auto',
            }}
            data-testid="ocr-document-region-mode-picker"
          >
            {(['text', 'table', 'note'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className="rounded px-2 py-1 text-xs font-medium capitalize text-slate-700 hover:bg-blue-50 hover:text-blue-700 dark:text-slate-200 dark:hover:bg-blue-950/40"
                onClick={() => commitOcrRegion(mode)}
              >
                {mode}
              </button>
            ))}
            {([
              { exportMark: 'equation', mode: 'review', label: 'Equation' },
              { exportMark: 'figure', mode: 'review', label: 'Figure' },
              { exportMark: 'complex-table', mode: 'table', label: 'Complex table' },
            ] as const).map((mark) => (
              <button
                key={mark.exportMark}
                type="button"
                className="rounded border border-indigo-200 bg-indigo-50 px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-200"
                data-testid={`ocr-document-region-mark-${mark.exportMark}`}
                onClick={() => commitOcrRegion(mark.mode, mark.exportMark)}
              >
                {mark.label}
              </button>
            ))}
            <button
              type="button"
              className="rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              onClick={() => setPendingOcrRegion(null)}
            >
              Cancel
            </button>
          </div>
        </>
      )}

      <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        {activeGuides.length > 0 && pageDimensions && (
           <CalloutSnapGuides guides={activeGuides} scale={scale} pageDimensions={pageDimensions} />
        )}

        {pageElements.map(element => (
          <CalloutElementNode
            key={element.id}
            element={element}
            scale={scale}
            pageDimensions={pageDimensions}
            onGuidesChange={setActiveGuides}
          />
        ))}
      </div>
    </div>
  );
};
