import React from 'react';
import { useEditorStore } from '@/core/editor/store';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { pdfRectToViewportRect } from '@/core/writer-v2/coordinateTransform';
import type { PdfRect, WriterElementV2, WriterPageViewport } from '@/core/writer-v2/types';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';

/** Preview only. It draws the same vector layout as export; the source box
 * remains the only editable text and no generated page is stored. */
export function WriterBlankFlowCanvas({ flow, pageIndex, viewport, pageCount, onEditSource, previewPageIndex = pageIndex, editEnabled = true, preserveFrame = false, previewDraft = false }: {
  flow: { bytes: Uint8Array; fragments: { pageIndex: number; rect: PdfRect }[]; story: WriterElementV2 };
  pageIndex: number;
  viewport: WriterPageViewport;
  pageCount?: number;
  previewPageIndex?: number;
  onEditSource?: () => void;
  editEnabled?: boolean;
  preserveFrame?: boolean;
  previewDraft?: boolean;
}) {
  const layer = React.useRef<HTMLCanvasElement>(null);
  // One committed raster per mounted table page; drafts cannot replace it.
  const committedFrame = React.useRef<{ bytes: Uint8Array; pageIndex: number; scale: number; target: HTMLCanvasElement } | undefined>(undefined);
  const [error, setError] = React.useState<string | null>(null);
  const fragment = flow.fragments.find(item => item.pageIndex === pageIndex);
  const editing = useWriterV2Store(s => s.editingId === flow.story.id);
  const editSource = () => {
    if (onEditSource) { onEditSource(); return; }
    useEditorStore.getState().setActiveMode('write');
    const writer = useWriterV2Store.getState();
    writer.setActiveBlankPage(flow.story.pageIndex + 1);
    if (flow.story.type === 'tableBox') {
      writer.dispatchWriterCommand({ type: 'SET_ACTIVE_WRITER_ELEMENT', id: flow.story.id });
    } else {
      writer.beginEditingWriterElement(flow.story.id);
    }
  };
  const show = Boolean(fragment && !(editing && pageIndex === flow.story.pageIndex));
  React.useEffect(() => {
    const canvas = layer.current;
    if (!show || !canvas) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const renderScale = Math.min(viewport.scale * ratio, 2200 / Math.max(viewport.pdfHeight, viewport.pdfWidth));
    const present = (target: HTMLCanvasElement) => {
      const visible = canvas.getContext('2d');
      if (!visible) throw new Error('Preview canvas could not open.');
      canvas.width = target.width;
      canvas.height = target.height;
      visible.drawImage(target, 0, 0);
    };
    const cached = committedFrame.current;
    if (preserveFrame && !previewDraft && cached?.bytes === flow.bytes
      && cached.pageIndex === previewPageIndex && cached.scale === renderScale) {
      present(cached.target);
      return;
    }
    let alive = true;
    let cancelRender: (() => void) | undefined;
    let started = false;
    const draw = async () => {
      if (started) return;
      started = true;
      setError(null);
      const lease = await PdfRendererAdapter.acquireDocument(flow.bytes);
      try {
        if (!alive) return;
        const page = await lease.doc.getPage(previewPageIndex + 1);
        if (!alive) return;
        const target = preserveFrame ? document.createElement('canvas') : canvas;
        const context = target.getContext('2d');
        if (!context) throw new Error('Preview canvas could not open.');
        const pixels = page.getViewport({ scale: renderScale });
        target.width = Math.ceil(pixels.width);
        target.height = Math.ceil(pixels.height);
        const task = page.render({
          canvas: target, canvasContext: context, viewport: pixels, background: 'rgba(0, 0, 0, 0)', annotationMode: 0,
        });
        cancelRender = () => task.cancel();
        await task.promise;
        if (preserveFrame && alive) {
          present(target);
          if (!previewDraft) committedFrame.current = { bytes: flow.bytes, pageIndex: previewPageIndex, scale: renderScale, target };
        }
      } finally { await lease.release(); }
    };
    const attempt = () => { void draw().catch(() => { if (alive) setError('Could not draw this Auto-flow preview. The editable text is still in the original box.'); }); };
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) attempt();
    }, { rootMargin: '320px' });
    if (observer) observer.observe(canvas); else attempt();
    return () => {
      alive = false;
      observer?.disconnect();
      cancelRender?.();
      if (!preserveFrame) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [flow.bytes, preserveFrame, previewDraft, previewPageIndex, show, viewport.pdfHeight, viewport.pdfWidth, viewport.scale]);
  if (!show || !fragment) return null;
  const rect = pdfRectToViewportRect(fragment.rect, viewport);
  return (
    <>
      <canvas ref={layer} aria-hidden="true" data-testid="writer-flow-preview-layer" className="pointer-events-none absolute inset-0 h-full w-full" />
      {error && <span role="status" className="absolute top-1 left-1 bg-amber-100 p-1 text-xs">{error}</span>}
      {editEnabled && <button
        type="button"
        data-testid="writer-flow-edit-source"
        aria-label={flow.story.type === 'tableBox' ? 'Edit Auto-flow table' : 'Edit Auto-flow text'}
        title={flow.story.type === 'tableBox' ? 'Edit the original table using Table Properties' : 'Edit in the original Writer box'}
        style={{ pointerEvents: 'auto', position: 'absolute', left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        className="border border-transparent bg-transparent hover:border-blue-600 focus-visible:border-blue-600"
        onClick={event => { event.stopPropagation(); editSource(); }}
      />}
      {pageCount !== undefined && pageIndex + 1 < pageCount && (
        <span className="pointer-events-none absolute right-3 bottom-3 rounded bg-white/90 p-1 text-xs text-slate-700">
          Continued on page {pageIndex + 2}
        </span>
      )}
    </>
  );
}
