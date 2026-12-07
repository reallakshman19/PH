import React from 'react';
import { useSessionStore } from '@/core/session/store';
import type { DocumentMutationOwner } from '@/core/session/mutationOwner';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { dispatchDurableWriterUiCommand } from '@/core/writer-v2/durableWriterUiDispatch';
import { getViewportSize, pdfRectToViewportRect, viewportRectToPdfRect } from '@/core/writer-v2/coordinateTransform';
import type { PdfRect, WriterElementV2, WriterPageViewport, WriterPdfFlowSlot } from '@/core/writer-v2/types';
import type { ExistingWriterFlowPreview } from '@/core/writer-v2/export/existingPdfWriterFlowPreview';

const FlowCanvas = React.lazy(() => import('./WriterBlankFlowCanvas').then(m => ({ default: m.WriterBlankFlowCanvas })));

export function usePdfWriterFlowPreview(story: WriterElementV2 | undefined, elements: WriterElementV2[], draftOwner?: DocumentMutationOwner) {
  const bytes = useSessionStore(s => s.workingBytes);
  const graph = useSessionStore(s => s.pageGraph);
  type Preview = { draftOwner?: DocumentMutationOwner; storyId: string; elements: WriterElementV2[]; bytes: Uint8Array; graph: NonNullable<typeof graph>; flow?: ExistingWriterFlowPreview | null; error?: string };
  const [committed, setCommitted] = React.useState<Preview>();
  const [transient, setTransient] = React.useState<Preview>();
  const result = draftOwner && transient?.draftOwner === draftOwner ? transient : committed;
  React.useEffect(() => {
    if (!story || !bytes || !graph) return;
    let live = true;
    const timer = setTimeout(() => {
      const publish = draftOwner ? setTransient : setCommitted;
      void import('@/core/writer-v2/export/existingPdfWriterFlowPreview').then(m => m.previewExistingPdfWriterFlow(bytes, elements, graph, Boolean(draftOwner),story.id))
        .then(flow => { if (live) publish({ draftOwner, storyId: story.id, elements, bytes, graph, flow }); })
        .catch(error => { if (live) publish({ draftOwner, storyId: story.id, elements, bytes, graph, error: describeError(error) }); });
    }, 140);
    return () => { live = false; clearTimeout(timer); };
  }, [story, elements, bytes, graph, draftOwner]);
  // A canceled edit must never keep displaying its draft while the
  // authoritative committed preview is being restored.
  if (!story || !result || result.storyId !== story.id || result.bytes !== bytes || result.graph !== graph) return undefined;
  if (result.elements === elements) return { ...result, pending: false };
  return result.flow ? { ...result, pending: true } : undefined;
}

function describeError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function WriterPdfFlowControls({ pageNumber, viewport, story, candidate, preview, previewError, previewPending, controlsVisible, editEnabled, previewDraft }: {
  pageNumber: number; viewport: WriterPageViewport; story?: WriterElementV2; candidate?: WriterElementV2;
  preview?: ExistingWriterFlowPreview | null; previewError?: string; previewPending?: boolean; controlsVisible: boolean; editEnabled: boolean; previewDraft?: boolean;
}) {
  const pageIndex = pageNumber - 1;
  const bytes = useSessionStore(s => s.workingBytes);
  const graph = useSessionStore(s => s.pageGraph);
  const pageId = graph?.pages[pageIndex]?.pageId;
  const [drawing, setDrawing] = React.useState(false);
  const [proposed, setProposed] = React.useState<PdfRect>();
  const [error, setError] = React.useState<string>();
  const [busy, setBusy] = React.useState(false);
  const drag = React.useRef<{ x: number; y: number } | null>(null);
  React.useEffect(() => {
    drag.current = null;
    const reset = window.setTimeout(() => { setDrawing(false); setProposed(undefined); setError(undefined); });
    return () => window.clearTimeout(reset);
  }, [bytes, controlsVisible, pageId, story?.id]);

  if (!bytes || !graph || !pageId || (!story && !candidate)) return null;
  const source = story ?? candidate!;
  const sourceIndex = graph.pages.findIndex(p => p.pageId === source.pageId);
  const anchorIndex = sourceIndex >= 0 ? sourceIndex : source.pageIndex;
  const slot = story?.pdfFlowSlots?.find(item => item.pageId === pageId);
  const fragment = preview?.fragments.find(item => item.pageIndex === pageIndex);
  const editable = !source.locked;
  const isTable = source.type === 'tableBox';
  const mutate = async (patchFactory: () => Promise<Partial<WriterElementV2>>) => {
    if (!editable || busy) return;
    setBusy(true); setError(undefined);
    try {
      const patch = await patchFactory();
      const liveSession = useSessionStore.getState();
      if (liveSession.workingBytes !== bytes || liveSession.pageGraph !== graph
          || useWriterV2Store.getState().elements.find(e => e.id === source.id) !== source) {
        throw new Error('The PDF or Writer box changed. Retry on the current page.');
      }
      const result = await dispatchDurableWriterUiCommand({ type: 'UPDATE_WRITER_ELEMENT', id: source.id, patch }, 'PDF Auto-flow approval');
      if (!result.changed) throw new Error('Could not update this Writer box.');
      setProposed(undefined); setDrawing(false);
    } catch (error) { setError(describeError(error)); }
    finally { setBusy(false); }
  };
  const getBasis = async () => {
    const { readWriterSlotBasis } = await import('@/core/writer-v2/export/existingPdfWriterFlowPreview');
    const basis = await readWriterSlotBasis(bytes, pageIndex);
    if (Math.abs(basis.width - viewport.pdfWidth) > .1 || Math.abs(basis.height - viewport.pdfHeight) > .1) {
      throw new Error('Wait for the PDF page to finish rendering, then retry.');
    }
    return basis;
  };
  const editSource = () => {
    const session = useSessionStore.getState();
    if (session.viewState.currentPage !== anchorIndex + 1) session.setPage(anchorIndex + 1);
    const writer = useWriterV2Store.getState();
    if (isTable) writer.dispatchWriterCommand({ type: 'SET_ACTIVE_WRITER_ELEMENT', id: source.id });
    else writer.beginEditingWriterElement(source.id);
  };
  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(bounds.width, event.clientX - bounds.left)),
      y: Math.max(0, Math.min(bounds.height, event.clientY - bounds.top)) };
  };
  const collect = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const start = drag.current;
    const end = point(event);
    return viewportRectToPdfRect({ x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y }, viewport);
  };
  const box = proposed ?? slot?.rect;
  const visibleBox = box && story && controlsVisible ? pdfRectToViewportRect(box, viewport) : undefined;
  // An opt-in control must not float on top of the box the user is trying to
  // select or re-edit. Once enabled, the flow controls are a separate tool.
  const candidateRect = !story ? pdfRectToViewportRect(source.rect, viewport) : undefined;
  const candidateBottom = candidateRect ? candidateRect.y + candidateRect.height : 0;
  const candidateControlsTop = candidateRect
    ? candidateBottom + 48 <= getViewportSize(viewport).height
      ? candidateBottom + 8
      : candidateRect.y - 40
    : undefined;
  return <>
    {preview && fragment?.painted && <React.Suspense fallback={null}>
      <FlowCanvas flow={preview} pageIndex={pageIndex} viewport={viewport} previewPageIndex={fragment.previewPageIndex} onEditSource={editSource} editEnabled={editEnabled && editable} preserveFrame={isTable} previewDraft={previewDraft} />
    </React.Suspense>}
    {visibleBox && <div aria-hidden="true" className="pointer-events-none absolute border-2 border-dashed border-blue-600 bg-blue-500/5"
      data-testid="writer-pdf-flow-slot" style={{ left: visibleBox.x, top: visibleBox.y, width: visibleBox.width, height: visibleBox.height }} />}
    {drawing && controlsVisible && <div data-testid="writer-pdf-flow-draw-surface"
      aria-label="Draw in empty space on the PDF page"
      className="pointer-events-auto absolute inset-0 cursor-crosshair touch-none"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = point(event); setProposed(undefined);
      }}
      onPointerMove={event => { if (drag.current) setProposed(collect(event)); }}
      onPointerUp={event => {
        const rect = collect(event); drag.current = null;
        if (rect) { setProposed(rect); setDrawing(false); }
      }}
      onPointerCancel={() => { drag.current = null; setDrawing(false); setProposed(undefined); }} />}
    {controlsVisible && pageIndex >= anchorIndex && <div role="group" aria-label="PDF Auto-flow" className="pointer-events-auto absolute left-2 top-10 z-40 max-w-[calc(100%-1rem)] rounded border border-slate-300 bg-white p-2 text-xs text-slate-900 shadow"
      style={candidateControlsTop === undefined ? undefined : { top: candidateControlsTop }}
      onPointerDown={event => event.stopPropagation()}>
      {!story && editable && anchorIndex === pageIndex && <button type="button" disabled={busy}
        onClick={() => void mutate(async () => ({ pdfFlowSlots: [], pdfFlowBasis: await getBasis() }))}>Enable PDF Auto-flow</button>}
      {story && <>
        <div className="flex flex-wrap items-center gap-2">
          <strong>PDF Auto-flow</strong>
          <button type="button" onClick={editSource} disabled={!editable}>{isTable ? 'Edit source table' : 'Edit source note'}</button>
          {editable && anchorIndex === pageIndex && <>
            <button type="button" disabled={busy} onClick={() => void mutate(async () => ({ pdfFlowBasis: await getBasis() }))}>Reapprove source box</button>
            <button type="button" disabled={busy} onClick={() => void mutate(async () => ({ pdfFlowSlots: undefined, pdfFlowBasis: undefined }))}>Turn off</button>
          </>}
          {editable && pageIndex > anchorIndex && !drawing && !proposed && <button type="button" disabled={busy}
            onClick={() => { setDrawing(true); setError(undefined); }}> {slot ? 'Redraw continuation box' : 'Draw continuation box'}</button>}
          {editable && (drawing || proposed) && <button type="button" onClick={() => { setDrawing(false); setProposed(undefined); }}>Cancel drawing</button>}
          {editable && proposed && pageIndex > anchorIndex && <button type="button" disabled={busy}
            onClick={() => void mutate(async () => {
              const padding = source.style.padding ?? 8;
              if (proposed.width < Math.max(28, 2 * padding + 4) || proposed.height < Math.max(28, 2 * padding + 4)) {
                throw new Error('Draw a larger continuation box.');
              }
              const placed: WriterPdfFlowSlot = { pageId, pageIndex, rect: proposed, basis: await getBasis() };
              return { pdfFlowSlots: [...story.pdfFlowSlots!.filter(item => item.pageId !== pageId), placed]
                .sort((a, b) => graph.pages.findIndex(p => p.pageId === a.pageId) - graph.pages.findIndex(p => p.pageId === b.pageId)) };
            })}>Approve continuation box</button>}
          {editable && slot && !drawing && !proposed && <button type="button" disabled={busy}
            onClick={() => void mutate(async () => ({ pdfFlowSlots: story.pdfFlowSlots!.filter(item => item.pageId !== pageId) }))}>Remove continuation box</button>}
          {editable && story.pdfFlowSlots?.some(item => !graph.pages.some(p => p.pageId === item.pageId)) && <button type="button" disabled={busy}
            onClick={() => void mutate(async () => ({ pdfFlowSlots: story.pdfFlowSlots!.filter(item => graph.pages.some(p => p.pageId === item.pageId)) }))}>Remove missing boxes</button>}
        </div>
        {drawing && <div>Drag over clear space. Check the rectangle before approving it.</div>}
        {!drawing && !proposed && !previewError && !preview && <div role="status">Measuring {isTable ? 'table rows' : 'text'}…</div>}
        {previewPending && <div role="status">Updating Auto-flow preview…</div>}
        {preview && !previewPending && preview.remainingLines > 0 && <div role="status">{preview.remainingLines} laid-out {preview.remainingLines === 1 ? 'line needs' : 'lines need'} more space. Approve another box on a later page. For a new page, use Organize → Insert Blank Page first.</div>}
        {!previewPending && preview?.unplacedRows && <div role="status">
          {preview.unplacedRows.first === preview.unplacedRows.last ? `Row ${preview.unplacedRows.first} needs` : `Rows ${preview.unplacedRows.first}–${preview.unplacedRows.last} need`} more space.
          Draw a larger box or approve another on a later page.
        </div>}
        {preview && !previewPending && !preview.unplacedRows && preview.remainingLines === 0 && <div role="status">
          {isTable ? (preview.continuationPageCount ? `All rows included; ${preview.continuationPageCount} continuation page(s) will be appended on export.` : 'All rows fit.') : 'All text fits.'} {fragment?.painted ? 'Review the preview on this page.' : 'No flow content on this page.'}
        </div>}
        {!previewPending && preview?.warnings?.map((warning,index)=><div key={index} role="status">{warning}</div>)}
        {!drawing && proposed && <div>Approval allows DocPlane to paint in the marked area. Choose clear space so nothing underneath is covered.</div>}
      </>}
      {busy && <div role="status">Updating Auto-flow…</div>}
      {(error || previewError) && <div role="alert">{error || previewError}</div>}
    </div>}
  </>;
}
