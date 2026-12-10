import { readNativeSelectionSpans } from './nativeTextSelection';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Move, Edit3, X, Loader2, MoveHorizontal } from 'lucide-react';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import type { ExistingTextSpan } from '@/core/existing-text/types';
import { createFrameFromSpans, sourceTextLayoutBasis, type ExistingTextFrame } from '@/core/existing-text/frameGeometry';
import { saveExistingTextCorrection, type ExistingTextCorrectionPlacement } from '@/core/existing-text/commitExistingTextDraft';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { commandBus } from '@/core/commands/bus';
import { materializePdfCommand } from '@/core/commands/types';
import { useToastStore } from '@/core/toast/store';

export interface ExistingTextFrameOverlayProps {
  pageNumber: number;
  pageId: string;
  scale: number;
  viewportWidth: number;
  viewportHeight: number;
  workingBytes: Uint8Array | null;
  documentKey: string | null;
  selectedSourceIndex: number | null;
  nativeSpan?: ExistingTextSpan;
  textItem: {
    id: string;
    sourceIndex?: number;
    text: string;
    x: number;
    y: number;
    width: number;
    height: number;
    fontSize: number;
  } | null;
  onDeselect: () => void;
  onOpenEditor?: (mode: 'edit' | 'widen', event?: { clientX: number; clientY: number; altKey?: boolean }) => void;
}

type DragMode = 'none' | 'move' | 'resize';
type ViewportBasis = readonly [number, number, number, number];

function pageDisplacement(x: number, y: number, scale: number, basis: ViewportBasis) {
  const [a, b, c, d] = basis;
  const determinant = a * d - b * c;
  return {
    x: Math.round((d * x - c * y) / (determinant * scale)),
    y: Math.round((a * y - b * x) / (determinant * scale)),
  };
}

export const ExistingTextFrameOverlay: React.FC<ExistingTextFrameOverlayProps> = ({
  pageNumber,
  pageId,
  scale,
  viewportHeight,
  workingBytes,
  documentKey,
  selectedSourceIndex,
  nativeSpan,
  textItem,
  onDeselect,
  onOpenEditor,
}) => {
  const addToast = useToastStore((s) => s.addToast);

  // Span resolution result, keyed by the inputs it was resolved for so stale
  // results never leak into a different page/document/selection.
  const [resolved, setResolved] = useState<{
    key: string;
    span: ExistingTextSpan | null;
    viewportBasis: ViewportBasis;
  } | null>(null);
  const resolveKey = workingBytes && documentKey && selectedSourceIndex !== null
    ? JSON.stringify([documentKey, pageNumber, pageId, nativeSpan?.id ?? selectedSourceIndex])
    : null;
  const current = resolved && resolved.key === resolveKey ? resolved : null;
  const span = current?.span ?? null;
  const loading = resolveKey !== null && current === null;
  const [committing, setCommitting] = useState<boolean>(false);
  const [copyDraft, setCopyDraft] = useState<{
    key: string; owner: DocumentMutationOwner; span: ExistingTextSpan;
    placement: ExistingTextCorrectionPlacement; reason: string;
  } | null>(null);
  const recoverable = copyDraft && copyDraft.key === resolveKey ? copyDraft : null;
  const retainFrameCopy = async () => {
    if (!recoverable || committing) return;
    setCommitting(true);
    try {
      const result = await saveExistingTextCorrection(recoverable.owner, recoverable.span,
        recoverable.span.text, undefined, recoverable.reason, undefined, recoverable.placement);
      setCopyDraft(null);
      addToast({ type: 'info', title: 'Editable copy placed', message: result.message });
    } catch (error) {
      addToast({ type: 'error', title: 'Editable copy not saved', message: error instanceof Error ? error.message : String(error) });
    } finally { setCommitting(false); }
  };

  // Drag interaction state
  const [dragMode, setDragMode] = useState<DragMode>('none');
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragStartRef = useRef({ clientX: 0, clientY: 0, pointerId: 0, resolveKey });

  // 1. Resolve domain ExistingTextSpan from page items
  useEffect(() => {
    if (!workingBytes || !documentKey || selectedSourceIndex === null || resolveKey === null) {
      return;
    }

    let active = true;
    const resolveSpan = async () => {
      let matchedSpan: ExistingTextSpan | null = null;
      let viewportBasis: ViewportBasis = [1, 0, 0, -1];
      try {
        const lease = await PdfRendererAdapter.acquireDocument(workingBytes);
        try {
          const page = await lease.doc.getPage(pageNumber);
          try {
            const [a, b, c, d] = page.getViewport({ scale: 1 }).transform;
            viewportBasis = [a, b, c, d];
            const context = { revisionId: documentKey, pageId, pageIndex: pageNumber - 1 };
            if (nativeSpan) {
              const spans = await readNativeSelectionSpans(workingBytes, context);
              if (!active) return;
              matchedSpan = spans.find(candidate => candidate.id === nativeSpan.id) ?? null;
            } else {
              const items = await PdfRendererAdapter.getPageExistingTextSourceItems(page);
              if (!active) return;
              const item = items.find(candidate => candidate.sourceIndex === selectedSourceIndex);
              if (item) matchedSpan = buildExistingTextSpan(context, item);
            }
          } finally {
            page.cleanup();
          }
        } finally {
          await lease.release();
        }
      } catch {
        // Resolution failed: the frame falls back to the viewport textItem bounds.
      }
      if (active) {
        setResolved({ key: resolveKey, span: matchedSpan, viewportBasis });
      }
    };

    void resolveSpan();
    return () => {
      active = false;
    };
  }, [workingBytes, documentKey, pageNumber, pageId, selectedSourceIndex, resolveKey, nativeSpan]);

  const currentFrame = useMemo<ExistingTextFrame | null>(() =>
    span && documentKey ? createFrameFromSpans([span], pageNumber - 1, pageId, documentKey) : null,
  [documentKey, span, pageNumber, pageId]);

  // Pointer drag gestures
  useEffect(() => {
    if (dragMode === 'none') return;

    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerId !== dragStartRef.current.pointerId) return;
      const deltaX = e.clientX - dragStartRef.current.clientX;
      const deltaY = e.clientY - dragStartRef.current.clientY;

      setDragOffset({ x: deltaX, y: deltaY });
    };

    const resetDrag = () => {
      setDragMode('none');
      setDragOffset({ x: 0, y: 0 });
    };

    const handlePointerCancel = (event: PointerEvent) => {
      if (event.pointerId === dragStartRef.current.pointerId) resetDrag();
    };

    const handlePointerUp = async (event: PointerEvent) => {
      const start = dragStartRef.current;
      if (event.pointerId !== start.pointerId) return;
      resetDrag();

      if (!currentFrame || !workingBytes || !documentKey || !current || !span || !resolveKey ||
          start.resolveKey !== resolveKey) return;
      const deltaX = event.clientX - start.clientX;
      const deltaY = event.clientY - start.clientY;

      const displacement = pageDisplacement(deltaX, deltaY, scale, current.viewportBasis);
      const { x: deltaXPt, y: deltaYPt } = displacement;

      if (!Number.isFinite(deltaXPt) || !Number.isFinite(deltaYPt) ||
          Math.hypot(deltaXPt, deltaYPt) < 2) return;

      const owner = captureDocumentMutationOwner();
      setCopyDraft(null);
      const offerCopy = (placement: ExistingTextCorrectionPlacement, reason: string) => {
        if (owner.session.documentKey === documentKey && isDocumentMutationOwnerCurrent(owner)) {
          setCopyDraft({ key: resolveKey, owner, span, placement, reason });
        }
      };
      if (dragMode === 'resize') {
        const basis = sourceTextLayoutBasis(span.transform);
        if (!basis) return;
        const width = Math.max(36, currentFrame.bounds.width + basis.baseline.x * deltaXPt + basis.baseline.y * deltaYPt);
        setCommitting(true);
        try {
          const result = await commandBus.execute({ workingBytes, command: materializePdfCommand({
            type: 'RESIZE_EXISTING_TEXT_BLOCK', payload: { schemaVersion: 1, sourcePageIndex: pageNumber-1, sourcePageId: pageId,
              intent: { schemaVersion: 1, sourceRevisionId: documentKey, pageIndex: pageNumber-1, pageId,
                frame: currentFrame, newWidthPt: width, handle: 'e', overflowPolicy: 'spillover' } },
          }, 'toolbar', documentKey) });
          const reason = result.error?.message ?? result.message;
          if (!result.success && !result.mutated && (result.error?.code === 'EXECUTION_FAILED' || result.error?.code === 'VALIDATION_FAILED')) {
            offerCopy({ widthPt: width }, reason);
          }
          addToast({ type: result.success ? 'success' : 'error', title: result.success ? 'Text frame resized' : 'Resize not applied', message: reason });
        } catch (error) { addToast({ type: 'error', title: 'Resize not applied', message: String(error) }); }
        finally { setCommitting(false); }
        return;
      }

      const targetXPt = currentFrame.bounds.x + deltaXPt;
      const targetYPt = currentFrame.bounds.y + deltaYPt;

      setCommitting(true);
      try {
        const result = await commandBus.execute({
          workingBytes,
          command: materializePdfCommand(
            {
              type: 'MOVE_EXISTING_TEXT_BLOCK',
              payload: {
                schemaVersion: 1,
                sourcePageIndex: pageNumber - 1,
                sourcePageId: pageId,
                intent: {
                  schemaVersion: 1,
                  sourceRevisionId: documentKey,
                  pageIndex: pageNumber - 1,
                  pageId,
                  frame: currentFrame,
                  sourceSpan: span,
                  targetPosition: { x: targetXPt, y: targetYPt },
                },
              },
            },
            'toolbar',
            documentKey,
          ),
        });

        if (!result.success) {
          const reason = result.error?.message ?? result.message;
          if (!result.mutated && (result.error?.code === 'EXECUTION_FAILED' || result.error?.code === 'VALIDATION_FAILED')) {
            offerCopy({ point: { x: targetXPt, y: targetYPt }, widthPt: currentFrame.bounds.width }, reason);
          }
          addToast({
            type: 'error',
            title: 'Move text frame failed',
            message: reason,
          });
          return;
        }

        addToast({
          type: 'success',
          title: 'Text frame moved',
          message: result.message ?? `Repositioned frame to (${targetXPt}, ${targetYPt}) pt`,
        });
      } catch (err) {
        addToast({
          type: 'error',
          title: 'Move failed',
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setCommitting(false);
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
    };
  }, [dragMode, currentFrame, current, span, workingBytes, documentKey, scale, pageNumber, pageId, resolveKey, addToast]);

  // Keyboard shortcut: Escape to deselect
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onDeselect();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onDeselect]);

  if (!currentFrame && !textItem) return null;

  // Compute DOM rectangle
  let domX = textItem ? textItem.x : currentFrame!.bounds.x * scale;
  let domY = textItem
    ? textItem.y
    : viewportHeight - (currentFrame!.bounds.y + currentFrame!.bounds.height) * scale;
  let domW = textItem ? textItem.width : currentFrame!.bounds.width * scale;
  if (dragMode === 'resize') domW = Math.max(36 * scale, domW + dragOffset.x);
  const domH = textItem ? textItem.height : currentFrame!.bounds.height * scale;

  // Apply live drag preview adjustments
  if (dragMode === 'move') {
    domX += dragOffset.x;
    domY += dragOffset.y;
  }

  const startDrag = (mode: DragMode, e: React.PointerEvent) => {
    if (!span || committing || e.altKey || e.button !== 0 || (e.target instanceof Element && e.target.closest('button'))) return;
    e.preventDefault();
    e.stopPropagation();
    dragStartRef.current = { clientX: e.clientX, clientY: e.clientY, pointerId: e.pointerId, resolveKey };
    setDragOffset({ x: 0, y: 0 });
    setDragMode(mode);
  };
  const previewDisplacement = current && dragMode === 'move'
    ? pageDisplacement(dragOffset.x, dragOffset.y, scale, current.viewportBasis)
    : null;

  return (
    <div
      data-testid="existing-text-frame-overlay"
      className="absolute z-20 pointer-events-auto select-none"
      style={{
        left: domX,
        top: domY,
        width: domW,
        height: domH,
      }}
    >
      {/* Outer bounding box border */}
      <div
        data-testid="frame-drag-body"
        onPointerDown={(e) => startDrag('move', e)}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onOpenEditor?.('edit', e);
        }}
        className={`w-full h-full touch-none border-2 border-dashed border-blue-500 bg-blue-500/10 cursor-move transition-colors duration-75 relative rounded-sm ${
          dragMode === 'move' ? 'border-blue-600 bg-blue-500/20 shadow-lg' : 'hover:border-blue-600'
        }`}
      >
        {span && span.direction !== 'ttb' && sourceTextLayoutBasis(span.transform) && <div data-testid="frame-resize-east" aria-label="Resize text frame" role="separator" onPointerDown={e => startDrag('resize', e)} className={`absolute z-10 touch-none cursor-ew-resize bg-blue-500/30 ${domW <= 12 || domH <= 4 ? "left-full ml-1 top-1/2 -translate-y-1/2 h-3 w-3" : "right-0 top-0 h-full w-3 max-w-[25%]"}`} />}
        {/* Anchor the entire action bar above the frame. A narrow text row must
            never wrap the bar down across its move/resize hit area. */}
        <div data-testid="frame-action-bar" className="absolute bottom-full mb-1 left-0 w-max whitespace-nowrap flex items-center gap-1.5 px-2 py-0.5 rounded bg-blue-600 text-white text-[11px] font-medium shadow-md pointer-events-auto">
          <Move className="w-3 h-3 cursor-move" />
          <span>Text Frame</span>
          {loading && <Loader2 className="w-3 h-3 animate-spin" />}
          {committing && <Loader2 className="w-3 h-3 animate-spin" />}
          {onOpenEditor && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenEditor('edit');
              }}
              title="Edit text content"
              className="ml-1 hover:text-blue-200"
            >
              <Edit3 className="w-3 h-3" />
            </button>
          )}
          {onOpenEditor && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenEditor('widen');
              }}
              title="Widen text"
              aria-label="Widen text"
              className="ml-1 hover:text-blue-200"
            >
              <MoveHorizontal className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDeselect();
            }}
            title="Deselect frame"
            className="hover:text-red-300"
          >
            <X className="w-3 h-3" />
          </button>
        </div>

        {recoverable && (
          <button type="button" disabled={committing}
            onClick={event => { event.stopPropagation(); void retainFrameCopy(); }}
            title="Keep an editable Writer copy without removing the original PDF text"
            className="absolute top-full left-0 mt-1 whitespace-nowrap rounded bg-blue-600 px-2 py-1 text-xs text-white">
            Keep editable copy
          </button>
        )}

        {/* Live Coordinate Tooltip during Move */}
        {previewDisplacement && currentFrame && (
          <div
            data-testid="frame-ghost-preview"
            className="absolute -bottom-7 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded bg-slate-900/90 text-white text-[10px] font-mono shadow whitespace-nowrap"
          >
            X: {currentFrame.bounds.x + previewDisplacement.x}pt, Y:{' '}
            {currentFrame.bounds.y + previewDisplacement.y}pt
          </div>
        )}


      </div>

      {/* Smart Alignment Guidelines when dragging */}
      {dragMode === 'move' && (
        <div data-testid="frame-guidelines" className="pointer-events-none">
          {/* Vertical guideline at frame center */}
          <div
            className="fixed top-0 bottom-0 border-l border-dashed border-red-500/60 pointer-events-none"
            style={{ left: domX + domW / 2 }}
          />
          {/* Horizontal guideline at frame center */}
          <div
            className="fixed left-0 right-0 border-t border-dashed border-red-500/60 pointer-events-none"
            style={{ top: domY + domH / 2 }}
          />
        </div>
      )}
    </div>
  );
};
