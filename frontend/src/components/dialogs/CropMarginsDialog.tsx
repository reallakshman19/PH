import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Crop, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { useSessionStore } from '@/core/session/store';
import { parsePageRangeString } from '@/core/pages/pageRangeParser';
import type { CropMarginOptions, CropMode, UniformMarginTrim } from '@/core/pdf-mutation/pdfMarginCropping';

export interface CropMarginsDialogProps {
  isOpen: boolean;
  totalDocumentPages: number;
  selectedPages: number[];
  currentPage: number;
  onClose: () => void;
  onConfirm: (options: CropMarginOptions) => Promise<boolean | void> | boolean | void;
}

const fields = [['Top', 'topPt'], ['Right', 'rightPt'], ['Bottom', 'bottomPt'], ['Left', 'leftPt']] as const;
const zeros = { topPt: 0, rightPt: 0, bottomPt: 0, leftPt: 0 };
const field = 'min-w-0 w-full rounded border border-slate-400 bg-white px-2 py-1.5 dark:bg-slate-900 dark:border-slate-600';

type Position = { x: number; y: number };
type Drag = { start: Position; end: Position };

function Preview({ bytes, pageIndex, margins, onMargins }: {
  bytes: Uint8Array; pageIndex: number; margins: UniformMarginTrim;
  onMargins: (margins: UniformMarginTrim) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();
  const [error, setError] = useState('');
  const [drag, setDrag] = useState<Drag>();
  const drawing = useRef<Drag | null>(null);

  useEffect(() => {
    let cancelled = false;
    let render: ReturnType<typeof PdfRendererAdapter.renderPage> | undefined;
    const canvas = canvasRef.current;
    if (!canvas) return;
    void (async () => {
      try {
        const lease = await PdfRendererAdapter.acquireDocument(bytes);
        try {
          if (cancelled) return;
          const page = await lease.doc.getPage(pageIndex + 1);
          if (cancelled) return;
          const source = page.getViewport({ scale: 1 });
          const scale = Math.min(1, 950 / Math.max(source.width, source.height));
          render = PdfRendererAdapter.renderPage(page, canvas, page.getViewport({ scale }));
          await render.completed;
          if (!cancelled) setDimensions({ width: source.width, height: source.height });
        } finally {
          await lease.release();
        }
      } catch {
        if (!cancelled) setError('Preview unavailable. You can still enter exact margins.');
      }
    })();
    return () => {
      cancelled = true;
      render?.cancel();
    };
  }, [bytes, pageIndex]);

  function point(event: React.PointerEvent<HTMLDivElement>): Position {
    const rect = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.max(0, Math.min(1, value));
    return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
  }

  const selection = drag ? {
    left: Math.min(drag.start.x, drag.end.x), top: Math.min(drag.start.y, drag.end.y),
    right: 1 - Math.max(drag.start.x, drag.end.x), bottom: 1 - Math.max(drag.start.y, drag.end.y),
  } : dimensions ? {
    left: margins.leftPt / dimensions.width, right: margins.rightPt / dimensions.width,
    top: margins.topPt / dimensions.height, bottom: margins.bottomPt / dimensions.height,
  } : null;
  const valid = selection && selection.left + selection.right < 1 && selection.top + selection.bottom < 1;

  return <div className="space-y-1">
    <p className="text-xs">{dimensions ? `Page ${pageIndex + 1}: drag to mark the area to keep, or enter margins below.` : error || 'Rendering page preview…'}</p>
    <div className="relative mx-auto w-fit touch-none overflow-hidden bg-slate-100"
      data-testid="page-crop-preview"
      onPointerDown={event => {
        if (event.button !== 0 || !dimensions) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const p = point(event);
        drawing.current = { start: p, end: p };
        setDrag(drawing.current);
      }}
      onPointerMove={event => {
        if (!drawing.current) return;
        drawing.current = { ...drawing.current, end: point(event) };
        setDrag(drawing.current);
      }}
      onPointerUp={event => {
        if (!drawing.current || !dimensions) return;
        const { start } = drawing.current;
        const end = point(event);
        drawing.current = null;
        setDrag(undefined);
        if (Math.abs(end.x - start.x) < 0.005 || Math.abs(end.y - start.y) < 0.005) return;
        const round = (n: number) => Math.round(n * 100) / 100;
        onMargins({
          leftPt: round(Math.min(start.x, end.x) * dimensions.width),
          rightPt: round((1 - Math.max(start.x, end.x)) * dimensions.width),
          topPt: round(Math.min(start.y, end.y) * dimensions.height),
          bottomPt: round((1 - Math.max(start.y, end.y)) * dimensions.height),
        });
      }}
      onPointerCancel={() => { drawing.current = null; setDrag(undefined); }}>
      <canvas ref={canvasRef} className={dimensions ? 'block max-h-64 max-w-full object-contain' : 'hidden'} aria-label="Page crop preview" />
      {valid && <div aria-hidden className="pointer-events-none absolute border-2 border-sky-500 shadow-[0_0_0_1000px_rgba(15,23,42,.55)]"
        style={{ left: selection.left * 100 + '%', right: selection.right * 100 + '%', top: selection.top * 100 + '%', bottom: selection.bottom * 100 + '%' }} />}
    </div>
    {dimensions && valid && <p className="text-xs" aria-live="polite">
      Visible area: {(dimensions.width * (1 - selection.left - selection.right)).toFixed(1)} × {(dimensions.height * (1 - selection.top - selection.bottom)).toFixed(1)} pt
    </p>}
  </div>;
}

function CropPanel({ totalDocumentPages, selectedPages, currentPage, onClose, onConfirm }: CropMarginsDialogProps) {
  const title = useId();
  const liveBytes = useSessionStore(state => state.workingBytes);
  const [bytes] = useState(liveBytes);
  const [selection] = useState(selectedPages.slice());
  const [page] = useState(currentPage || 1);
  const [mode, setMode] = useState<CropMode>('uniform');
  const [scope, setScope] = useState(selection.length > 1 ? 'selected' : 'current');
  const [range, setRange] = useState('');
  const [autoPaddingPt, setPadding] = useState(14);
  const [margins, setMargins] = useState(zeros);
  const [busy, setBusy] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [failed, setFailed] = useState(false);
  const parsed = scope === 'range' ? parsePageRangeString(range, totalDocumentPages) : null;
  const pageIndices = scope === 'all' ? undefined : parsed ? parsed.pageIndices
    : (scope === 'selected' ? selection : [page]).map(number => number - 1);
  const previewIndex = pageIndices?.[0] ?? page - 1;
  const stale = bytes !== liveBytes;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || stale || (parsed && !parsed.valid)) return;
    setBusy(true);
    setFailed(false);
    try {
      const applied = await onConfirm({ mode, uniformMargins: mode === 'uniform' ? margins : undefined, autoPaddingPt, pageIndices });
      if (applied !== false) onClose();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <section role="dialog" aria-labelledby={title} className={'fixed right-2 top-16 z-50 max-h-[calc(100dvh-5rem)] overflow-auto rounded-lg border border-slate-300 bg-white text-slate-900 shadow-xl dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 ' + (collapsed ? 'w-fit' : 'w-[min(24rem,calc(100vw-1rem))]')}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          if (!busy) onClose();
        }
      }}>
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950">
        <Crop size={17} aria-hidden />
        <h2 id={title} className="flex-1 text-sm font-semibold">Crop pages</h2>
        <Button type="button" size="icon" variant="ghost" aria-label={collapsed ? 'Expand crop panel' : 'Collapse crop panel'} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <PanelRightOpen size={17} /> : <PanelRightClose size={17} />}
        </Button>
        <Button type="button" variant="ghost" aria-label="Close crop panel" disabled={busy} onClick={onClose}>×</Button>
      </header>
      {!collapsed && <form className="space-y-3 p-3 text-sm" onSubmit={submit}>
        <div className="grid grid-cols-2 gap-2">
          <label>Method<select className={field} value={mode} onChange={e => setMode(e.target.value as CropMode)}>
            <option value="uniform">Draw or enter margins</option><option value="auto">Auto-trim whitespace</option><option value="reset">Reset crop</option>
          </select></label>
          <label>Apply to<select className={field} value={scope} onChange={e => setScope(e.target.value)}>
            <option value="current">Current page ({page})</option>
            {selection.length > 0 && <option value="selected">Selected ({selection.length})</option>}
            <option value="range">Page range</option><option value="all">All pages ({totalDocumentPages})</option>
          </select></label>
        </div>
        {scope === 'range' && <label>Page range<input className={field} value={range} onChange={e => setRange(e.target.value)} placeholder="1–3, 5" /></label>}
        {parsed && !parsed.valid && range.trim() && <p role="alert">{parsed.error}</p>}
        {mode === 'uniform' && <>
          {bytes && <Preview key={previewIndex} bytes={bytes} pageIndex={previewIndex} margins={margins} onMargins={setMargins} />}
          <fieldset className="grid grid-cols-2 gap-2"><legend className="text-xs font-medium">Trim margins (pt)</legend>
            {fields.map(([label, key]) => <label key={key}>{label}<input className={field} type="number" min="0" step="0.01" required
              value={margins[key]} onChange={event => setMargins(previous => ({ ...previous, [key]: Number(event.target.value) }))} /></label>)}
          </fieldset>
          {(scope === 'all' || (pageIndices?.length ?? 0) > 1) && <p className="text-xs">The same margins are applied to each page’s visible edges.</p>}
        </>}
        {mode === 'auto' && <label>Whitespace padding (pt)<input type="number" className={field} min="0" max="72" value={autoPaddingPt} onChange={e => setPadding(Number(e.target.value))} /></label>}
        {mode === 'reset' && <p>Restore the visible boundary from before your first crop in DocPlane.</p>}
        <p className="text-xs text-slate-600 dark:text-slate-300">Content and annotations outside the boundary are hidden, not deleted. Crop is not redaction.</p>
        {stale && !busy && <p role="alert">The PDF changed. Close and reopen Crop pages to refresh the preview.</p>}
        {failed && <p role="alert">Crop was not applied. Check the margins and the status message.</p>}
        <Button type="submit" variant="primary" disabled={busy || stale || (parsed !== null && !parsed.valid)}>{busy ? 'Applying…' : mode === 'reset' ? 'Reset crop' : 'Apply crop'}</Button>
      </form>}
    </section>, document.body);
}

export const CropMarginsDialog: React.FC<CropMarginsDialogProps> = props => props.isOpen ? <CropPanel {...props} /> : null;
