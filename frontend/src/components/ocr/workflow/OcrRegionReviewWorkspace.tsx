import React from 'react';
import { newChartHistory,commitChart,undoChart,redoChart,type ChartHistory } from '@/core/chart/chartHistory';
const ManualChartPanel = React.lazy(() => import('../chart/ManualChartPanel'));
import type { OcrRegion } from '@/core/ocr/ocrRegionModel';
import type { OcrExecutionPolicy } from '@/core/ocr/ocrExecutionPolicy';
import type { OcrJobRunnerPageInput } from '@/core/ocr/ocrJobRunner';
import type { OcrTableBlock } from '@/core/ocr/types';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { beginOcrAreaSelection } from '@/core/ocr/ocrWorkspaceActions';
import { resolveOcrRegionPageInput } from '@/core/ocr/ocrRegionRasterBridge';
import { OcrRegionListPanel } from '../OcrRegionListPanel';
import { OcrRegionActionPanel } from '../OcrRegionActionPanel';
import { OcrVerifiedTablePanel } from '../OcrVerifiedTablePanel';
import { PaddlePagePreviewPanel } from '../PaddlePagePreviewPanel';
import { Button } from '@/components/ui/Button';

export interface OcrRegionReviewWorkspaceProps {
  documentFingerprint: string;
  regions: OcrRegion[];
  selectedRegionId: string | null;
  visible?: boolean;
  showSelectionHelp?: boolean;
  processingPolicy?: OcrExecutionPolicy;
  paddlePreviewPdfBytes?: Uint8Array | null;
  onSelectRegionId: (id: string | null) => void;
  pages?: OcrJobRunnerPageInput[];
  pdfBytes?: Uint8Array | null;
  onRegionTableFound?: (tableBlock: OcrTableBlock | null) => void;
  onWriterElementCreated?: (element: WriterElementV2) => void;
  onInsertWriterElements?: (elements:WriterElementV2[])=>void|Promise<void>;
}

export const OcrRegionReviewWorkspace: React.FC<OcrRegionReviewWorkspaceProps> = ({
  documentFingerprint,
  regions,
  selectedRegionId,
  visible = true,
  showSelectionHelp = true,
  processingPolicy,
  paddlePreviewPdfBytes,
  onSelectRegionId,
  pages,
  pdfBytes = null,
  onRegionTableFound,
  onWriterElementCreated,
  onInsertWriterElements,
}) => {
  const currentOcr=useOcrStore(state=>state.correctedResult);
  const [lastWriterElementType, setLastWriterElementType] = React.useState<string | null>(null);
  const reviewRef=React.useRef<HTMLDivElement>(null);

  const selectedRegion = React.useMemo(() => {
    if (!selectedRegionId) return null;
    return regions.find((region) => region.id === selectedRegionId) ?? null;
  }, [regions, selectedRegionId]);

  const [chartOpen, setChartOpen] = React.useState(false);
  const [chartDrafts, setChartDrafts] = React.useState<Record<string, ChartHistory>>({});
  const chartHistoryRef=React.useRef<Record<string,ChartHistory>>({});
  const chartKey = selectedRegion ? JSON.stringify([documentFingerprint, selectedRegion.id, selectedRegion.pageId, selectedRegion.pageIndex, selectedRegion.bbox]) : '';
  function changeChart(update:(h:ChartHistory)=>ChartHistory){
    if(!selectedRegion)return;
    const store=useOcrStore.getState();
    const current=store.regions.find(r=>r.id===selectedRegion.id&&r.documentFingerprint===documentFingerprint);
    if(!current)return;
    const currentKey=JSON.stringify([documentFingerprint,current.id,current.pageId,current.pageIndex,current.bbox]);
    if(currentKey!==chartKey)return;
    const saved=chartHistoryRef.current[chartKey];
    const prior=saved&&saved.present===current.chartDraft?saved:{...newChartHistory(),present:current.chartDraft??newChartHistory().present};
    const next=update(prior);
    chartHistoryRef.current[chartKey]=next;
    store.upsertOcrRegion({...current,chartDraft:next.present,updatedAt:new Date().toISOString()});
    setChartDrafts(prev=>({...prev,[chartKey]:next}));
  }
  const activeRegionId=selectedRegion?.id;
  React.useEffect(()=>{
    if(!visible || !activeRegionId)return;
    reviewRef.current?.focus({preventScroll:true});
    reviewRef.current?.scrollIntoView?.({block:'nearest'});
  },[activeRegionId,visible]);

  const selectedRegionPageInput = React.useMemo(() => {
    if (!selectedRegion) return null;
    return pages?.find((page) => page.pageIndex === selectedRegion.pageIndex) ?? null;
  }, [pages, selectedRegion]);

  return (
    <div
      className="space-y-2"
      hidden={!visible}
      data-testid="ocr-review-workspace-regions"
      ref={reviewRef}
      tabIndex={-1}
      role="region"
      aria-label="OCR area review"
    >
      {showSelectionHelp && <div
        className="rounded border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-100"
        data-testid="ocr-region-document-guidance"
      >
        <div className="font-semibold">Select OCR areas on the PDF itself</div>
        <p className="mt-1 text-[11px] text-blue-700 dark:text-blue-300">
          Mark a rectangle on the PDF, then review or read that area here.
        </p>
        <Button
          variant="secondary"
          size="sm"
          className="mt-2 h-7 text-xs"
          onClick={()=>beginOcrAreaSelection(documentFingerprint)}
        >
          {regions.length?'Mark another OCR area':'Select OCR Area'}
        </Button>
      </div>}

      {regions.length > 0 ? (
        <OcrRegionListPanel
          regions={regions}
          selectedRegionId={selectedRegionId}
          onSelectRegion={(region) => {
            onSelectRegionId(region.id);
            useOcrStore.getState().focusOcrTarget({
              documentFingerprint,
              pageIndex: region.pageIndex,
              bbox: region.bbox,
              targetId: region.id,
              source: 'region',
              label: `OCR ${region.mode} area`,
            });
          }}
          onDeleteRegion={(regionId) => {
            useOcrStore.getState().deleteOcrRegion(regionId);
            if (selectedRegionId === regionId) {
              onSelectRegionId(null);
            }
          }}
        />
      ) : null}

      {selectedRegion && pdfBytes?.byteLength ? <div className="space-y-2">
        <Button variant="secondary" size="sm" onClick={() => setChartOpen(v => !v)}>{chartOpen ? 'Close Chart to Table' : 'Chart to Table'}</Button>
        {chartOpen && visible && <React.Suspense fallback={<p>Loading chart tools…</p>}>
          <ManualChartPanel key={chartKey} region={selectedRegion} pdfBytes={pdfBytes} draft={selectedRegion.chartDraft??newChartHistory().present} onChange={update=>changeChart(h=>commitChart(h,update))} canUndo={Boolean(chartDrafts[chartKey]?.past.length)} canRedo={Boolean(chartDrafts[chartKey]?.future.length)} onUndo={()=>changeChart(undoChart)} onRedo={()=>changeChart(redoChart)} onInsertWriter={onInsertWriterElements?element=>onInsertWriterElements([element]):undefined} onQueueWriter={onWriterElementCreated}/>
        </React.Suspense>}
      </div> : null}
      <OcrRegionActionPanel
        region={selectedRegion}
        processingPolicy={processingPolicy}
        canPrepareImage={Boolean(pdfBytes?.byteLength)}
        pageInput={selectedRegionPageInput}
        resolvePageInput={
          selectedRegion && (pdfBytes || selectedRegionPageInput)
            ? async (region, signal, rasterSettings) => {
                const resolved = await resolveOcrRegionPageInput({
                  region,
                  pdfBytes,
                  fallbackPageInput: selectedRegionPageInput,
                  mimeType: 'image/png',
                  ...rasterSettings,
                  suppressAnnotations: true,
                  includeOriginal: region.exportMark === 'equation' && rasterSettings?.preprocessing.mode !== 'none',
                  signal,
                });
                return {
                  pageInput: resolved.pageInput,
                  diagnostics: resolved.diagnostics,
                  rasterized: resolved.source === 'pdf-raster',
                  originalCrop: region.exportMark === 'equation' && resolved.rasterizedPage
                    ? resolved.rasterizedPage.originalImageBytes ?? resolved.rasterizedPage.imageBytes : undefined,
                };
              }
            : undefined
        }
        onRegionResult={(result) => {
          const tableBlock = result.blocks.find(
            (block): block is OcrTableBlock => block.type === 'table',
          );
          onRegionTableFound?.(tableBlock ?? null);
        }}
        onWriterElementCreated={(element) => {
          setLastWriterElementType(element.type);
          onWriterElementCreated?.(element);
        }}
      />

      {visible && selectedRegion?.geometryProvenance === 'pdf-user-space-v2'
        && selectedRegion.mode !== 'table' && paddlePreviewPdfBytes?.byteLength && (
          <PaddlePagePreviewPanel
            documentFingerprint={documentFingerprint}
            pageIndex={selectedRegion.pageIndex}
            pdfBytes={paddlePreviewPdfBytes}
            region={selectedRegion}
            primaryPage={currentOcr?.documentFingerprint===documentFingerprint?currentOcr.pages.find(p=>selectedRegion.pageId&&p.pageId?selectedRegion.pageId===p.pageId:(p.pageIndex??p.pageNumber-1)===selectedRegion.pageIndex):undefined}
          />
        )}
      {selectedRegion && pdfBytes && (
        <OcrVerifiedTablePanel region={selectedRegion} pdfBytes={pdfBytes} processingPolicy={processingPolicy} />
      )}

      {lastWriterElementType ? (
        <p
          className="rounded border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-700 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300"
          data-testid="ocr-region-writer-created"
        >
          Region created Writer element: {lastWriterElementType}
        </p>
      ) : null}
    </div>
  );
};

export default OcrRegionReviewWorkspace;
