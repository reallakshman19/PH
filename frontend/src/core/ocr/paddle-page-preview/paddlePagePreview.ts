import { NeuralWorkerClient } from '../../../../vendor/paddle-q04c/worker/workerClient';
import { recognizeForReview } from '../../../../vendor/paddle-q04c/integration/reviewEngine';
import { raceWithAbort } from '../../cancellation/operationCancellation';
import type { PdfRect } from '../../writer-v2/types';
import {
  loadPdfDocumentForOcrRasterizer,
  rasterizePdfPageForOcr,
  type RasterizePdfPageInput,
} from '../pdfPageRasterizer';
import type { AlternateOcrLine } from './compareOcrLineReadings';
import { needsCompactPaddlePageDetector, paddlePageConfig } from './paddlePageConfig';

export interface PaddlePagePreviewInput {
  documentFingerprint: string;
  pageIndex: number;
  pdfBytes: Uint8Array;
  region?: PdfRect;
  /** Explicit user choice for review of a selected physical crop. */
  cropDpi?: number;
  /** Explicit alternate reading of the complete selected word region. */
  selectedWordCrop?:boolean;
  /** Optional local visual review of the same pixels passed to recognition. */
  onCropRaster?:(bytes:Uint8Array)=>void;
  signal: AbortSignal;
}

export interface PaddlePagePreviewResult {
  pageIndex: number;
  rasterWidth: number;
  rasterHeight: number;
  inputScope: 'page' | 'image-regions' | 'area';
  status: 'recognized' | 'partial' | 'no-text-detected';
  lines: readonly string[];
  /** Measured line envelopes for review only, not authoritative glyph locations. */
  positionedLines?: readonly AlternateOcrLine[];
  selectedWordCrop?:boolean;
}

async function rasterizePaddleCrop(
  pdfBytes: Uint8Array,
  options: RasterizePdfPageInput,
) {
  const { pageIndex, signal } = options;
  const opening = loadPdfDocumentForOcrRasterizer(pdfBytes);
  const document = await raceWithAbort(opening, signal, 'open PaddleOCR crop source', () => {
    void opening.then(late => late.destroy?.()).catch(() => undefined);
  });

  try {
    const sourcePage = await raceWithAbort(
      document.getPage(pageIndex + 1), signal, 'read PaddleOCR crop source page',
    );
    const { width, height } = sourcePage.getViewport({ scale: 1 });
    const raster = await rasterizePdfPageForOcr({ ...options, document });
    return { ...raster, fullViewport: { width, height } };
  } finally {
    await document.destroy?.().catch(() => undefined);
  }
}

export async function runPaddlePagePreview({
  documentFingerprint,
  pageIndex,
  pdfBytes,
  region,
  cropDpi,
  selectedWordCrop,
  onCropRaster,
  signal,
}: PaddlePagePreviewInput): Promise<PaddlePagePreviewResult> {
  signal.throwIfAborted();
  if(selectedWordCrop&&!region)throw new Error('Select a source word before reading the complete crop.');
  if(cropDpi!==undefined&&(!Number.isFinite(cropDpi)||cropDpi<=0||cropDpi>600))throw new Error('Select a crop resolution up to 600 DPI.');
  const maxCanvasPixels = paddlePageConfig.pipeline.limits.maxPixels;
  const options: RasterizePdfPageInput = {
    pageIndex,
    region: region && { ...region },
    ...(region ? { scale: (cropDpi ?? 300) / 72 } : {}),
    mimeType: 'image/png',
    maxCanvasPixels,
    skipNativePageRaster: true,
    suppressAnnotations: true,
    preprocessing: { mode: 'none' },
    signal,
  };
  const page = region
    ? await rasterizePaddleCrop(pdfBytes, options)
    : await rasterizePdfPageForOcr({ ...options, pdfBytes });
  signal.throwIfAborted();
  const native = page.nativePageResult;
  if (!region && native?.pageType === 'bornDigital') {
    throw new Error('This page has selectable PDF text. Use Read pages to extract it.');
  }
  const imageRegions = native?.pageType === 'mixed'
    && native.diagnostics?.some(({ code }) => code === 'OCR_MIXED_IMAGE_REGIONS');
  if (!region && native?.pageType === 'mixed' && !imageRegions) {
    throw new Error('The scanned part of this page could not be isolated. Mark it under Read areas to compare it with PaddleOCR.');
  }
  if (page.diagnostics.some(diagnostic => diagnostic.level === 'error') || !page.imageBytes.length
    || page.rasterWidth * page.rasterHeight > maxCanvasPixels) {
    throw new Error(region
      ? 'This area could not be prepared for PaddleOCR.'
      : 'This page could not be prepared for PaddleOCR.');
  }

  if(region&&onCropRaster){signal.throwIfAborted();onCropRaster(page.imageBytes);}
  const useCompactDetector = Boolean(region)
    || needsCompactPaddlePageDetector({ width: page.rasterWidth, height: page.rasterHeight });
  const review = await recognizeForReview(
    {
      documentFingerprint,
      pages: [page],
      profile: { id: selectedWordCrop?'paddle-selected-word-preview':region ? 'paddle-crop-preview' : 'paddle-page-preview' },
      abortSignal: signal,
    },
    () => new NeuralWorkerClient(() => selectedWordCrop
      ? new Worker(new URL('./paddleSelectedWord.worker.ts', import.meta.url), {type:'module'})
      : useCompactDetector
      ? new Worker(new URL('./paddleCropPreview.worker.ts', import.meta.url), { type: 'module' })
      : new Worker(new URL('./paddlePagePreview.worker.ts', import.meta.url), { type: 'module' })),
    paddlePageConfig.pipeline.limits.timeoutMs,
  );
  const [evidence] = review.evidence;
  return {
    pageIndex: evidence.page.pageIndex,
    rasterWidth: page.rasterWidth,
    rasterHeight: page.rasterHeight,
    inputScope: region ? 'area' : imageRegions ? 'image-regions' : 'page',
    status: evidence.raw.status,
    ...(selectedWordCrop?{selectedWordCrop:true}:{}),
    lines: evidence.page.lines.map(line => line.text),
    positionedLines: evidence.page.lines.map(({id,text,bbox})=>({id,text,bbox:{...bbox}})),
  };
}
