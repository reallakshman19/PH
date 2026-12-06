import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFPageProxy } from 'pdfjs-dist';
import ManualChartPanel from '@/components/ocr/chart/ManualChartPanel';
import { commitChart, newChartHistory, redoChart, undoChart, type ChartHistory } from '@/core/chart/chartHistory';
import { guidedCropBounds } from '@/core/ocr/guidedRegionGeometry';
import { createOcrRegion } from '@/core/ocr/ocrRegionModel';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { insertOcrTableIntoCurrentWriter } from '@/core/ocr/ocrWriterBridge';
import type { SourceRegion } from '@/core/engineering-workspace/sourceRegions';
import { isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';

const button = 'rounded border px-2 py-1 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800';

export function GuidedPdfChart({ page, owner, source, onBack, onRedraw }: {
  page: PDFPageProxy;
  owner: DocumentMutationOwner;
  source: SourceRegion;
  onBack: () => void;
  onRedraw: () => void;
}) {
  const [history, setHistory] = useState(newChartHistory);
  const historyRef = useRef(history);
  const alive = useRef(false);
  const inserting = useRef(false);
  const persisted = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    alive.current = true;
    heading.current?.focus({ preventScroll: true });
    return () => { alive.current = false; };
  }, []);

  const { documentKey, pageGraph, workingBytes } = owner.session;
  const region = useMemo(() => {
    const pageIndex = source.pageNumber - 1;
    const pageId = pageGraph?.pages[pageIndex]?.pageId;
    if (!documentKey || !pageId || page.pageNumber !== source.pageNumber) return;
    return createOcrRegion({
      id: source.id, documentFingerprint: documentKey, pageId, pageIndex,
      bbox: guidedCropBounds(page.getViewport({ scale: 1 }), source.rect),
      mode: 'review', geometryProvenance: 'pdf-user-space-v2',
    });
  }, [documentKey, pageGraph, page, source]);

  const isCurrent = useCallback(() => Boolean(region && alive.current && isDocumentMutationOwnerCurrent(owner)), [owner, region]);
  function moveHistory(update: (previous: ChartHistory) => ChartHistory) {
    if (!region || !isCurrent()) return;
    const previous = historyRef.current;
    const next = update(previous);
    if (next === previous) return;
    // No empty OCR region is created by opening, collapsing, or cancelling a crop.
    // Once edited, the same document-scoped chart can be reopened from OCR → Read areas.
    const store = useOcrStore.getState();
    const existing = store.regions.find(entry => entry.id === region.id);
    if (persisted.current ? existing?.chartDraft !== previous.present : !!existing) return;
    historyRef.current = next;
    persisted.current = true;
    store.upsertOcrRegion({ ...region, chartDraft: next.present, updatedAt: new Date().toISOString() });
    setHistory(next);
  }

  function leave(action: () => void) {
    alive.current = false;
    action();
  }

  return <section className="flex min-h-0 flex-1 flex-col p-3" aria-label="Chart to Table editor">
    <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2">
      <button type="button" className={button} onClick={() => leave(onBack)}>Back to PDF</button>
      <h2 ref={heading} tabIndex={-1} className="text-sm font-semibold">Chart to Table · Page {source.pageNumber}</h2>
      <button type="button" className={button} onClick={() => leave(onRedraw)}>Redraw region</button>
    </div>
    <div className="min-h-0 flex-1 overflow-auto">
      {!region || !workingBytes?.byteLength ? <p role="alert">The original chart area is no longer available. Select the area again.</p> :
        <ManualChartPanel region={region} pdfBytes={workingBytes}
          draft={history.present} onChange={update => moveHistory(prior => commitChart(prior, update))}
          canUndo={history.past.length > 0} canRedo={history.future.length > 0}
          onUndo={() => moveHistory(undoChart)} onRedo={() => moveHistory(redoChart)}
          onInsertWriter={async element => {
            if (inserting.current) throw new Error('A chart table is already being inserted.');
            inserting.current = true;
            try {
              if (!isCurrent()) throw new Error('The source PDF changed. Select the chart again.');
              const result = await insertOcrTableIntoCurrentWriter(element, isCurrent);
              if (!result.changed) throw new Error(result.reason);
            } finally {
              inserting.current = false;
            }
          }} />}
    </div>
  </section>;
}
