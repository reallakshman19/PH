import type { OcrEnginePageInput } from './engines/ocrEngineContract';
import type { OcrPipelineMode } from './ocrPipelineMode';
import {
  createPlaceholderOcrPageInputs,
  resolveOcrPipelineMode,
  type OcrPipelineCapabilities,
  type ResolvedOcrPipelineMode,
} from './ocrPipelineMode';
import {
  rasterizeForOcrWithOptionalWorker,
} from './ocrWorkerRasterBridge';
import {
  createOcrBatchTasksFromPageIndexes,
  type OcrBatchTask,
} from './ocrBatchScheduler';
import type { OcrRasterWorkerClient } from './workers/ocrRasterWorkerClient';
import type { OcrRasterWorkerProgressPayload } from './workers/ocrRasterWorkerTypes';
import type { OcrPreprocessingOptions } from './preprocessing/ocrImagePreprocessor';

export type OcrPipelineRasterPlanKind =
  | 'explicit-pages'
  | 'placeholder-pages'
  | 'main-thread-raster'
  | 'worker-raster';

export interface OcrPipelineBatchTaskInput {
  pageIndexes: number[];
}

export interface OcrPipelineBatchPlannerInput {
  mode: OcrPipelineMode;
  capabilities?: Partial<OcrPipelineCapabilities>;

  pdfBytes?: Uint8Array | null;
  explicitPages?: OcrEnginePageInput[];

  pageIndexes: number[];
  batchSize: number;

  rasterScale: number;
  maxCanvasPixels: number;
  preprocessing?: OcrPreprocessingOptions;
  forceOcr?: boolean;

  rasterWorkerClient?: Pick<OcrRasterWorkerClient, 'rasterizePages' | 'dispose'>;
  signal?: AbortSignal;
  onRasterProgress?: (progress: OcrRasterWorkerProgressPayload) => void;
}

export interface OcrPipelineBatchPlan {
  resolvedMode: ResolvedOcrPipelineMode;
  rasterPlanKind: OcrPipelineRasterPlanKind;
  pageIndexes: number[];
  /** Empty by design: planning must not retain pre-rasterized image buffers. */
  pageInputs: OcrEnginePageInput[];
  batchTasks: OcrBatchTask<OcrPipelineBatchTaskInput>[];
  diagnostics: OcrPipelineBatchPlannerDiagnostic[];
}

export interface OcrPipelineBatchPlannerDiagnostic {
  level: 'info' | 'warning' | 'error';
  code:
    | 'OCR_PIPELINE_BATCH_READY'
    | 'OCR_PIPELINE_BATCH_EMPTY'
    | 'OCR_PIPELINE_EXPLICIT_PAGES_USED'
    | 'OCR_PIPELINE_PLACEHOLDER_PAGES_USED'
    | 'OCR_PIPELINE_MAIN_RASTER_USED'
    | 'OCR_PIPELINE_WORKER_RASTER_USED'
    | 'OCR_PIPELINE_BATCH_SIZE_NORMALIZED';
  message: string;
}

export async function createOcrPipelineBatchPlan(
  input: OcrPipelineBatchPlannerInput,
): Promise<OcrPipelineBatchPlan> {
  const resolvedMode = resolveOcrPipelineMode({
    requestedMode: input.mode,
    capabilities: input.capabilities,
  });

  const diagnostics: OcrPipelineBatchPlannerDiagnostic[] = [];
  const pageIndexes = normalizePipelinePageIndexes(input.pageIndexes);
  const batchSize = normalizeBatchSize(input.batchSize);

  if (batchSize !== input.batchSize) {
    diagnostics.push({
      level: 'info',
      code: 'OCR_PIPELINE_BATCH_SIZE_NORMALIZED',
      message: `OCR batch size normalized to ${batchSize}.`,
    });
  }

  if (pageIndexes.length === 0) {
    diagnostics.push({
      level: 'error',
      code: 'OCR_PIPELINE_BATCH_EMPTY',
      message: 'No OCR pages are available for pipeline batch planning.',
    });

    return {
      resolvedMode,
      rasterPlanKind: 'placeholder-pages',
      pageIndexes: [],
      pageInputs: [],
      batchTasks: [],
      diagnostics,
    };
  }

  const rasterPlanKind: OcrPipelineRasterPlanKind =
    input.explicitPages && input.explicitPages.length > 0
      ? 'explicit-pages'
      : !input.pdfBytes
        ? 'placeholder-pages'
        : resolvedMode.effectiveMode === 'worker-raster-worker-ocr'
          ? 'worker-raster'
          : 'main-thread-raster';

  if (rasterPlanKind === 'explicit-pages') {
    const usableCount = filterExplicitPagesByPageIndexes(
      input.explicitPages ?? [],
      pageIndexes,
    ).length;
    diagnostics.push({
      level: 'info',
      code: 'OCR_PIPELINE_EXPLICIT_PAGES_USED',
      message: `${usableCount} explicit OCR page input(s) planned.`,
    });
  } else if (rasterPlanKind === 'placeholder-pages') {
    diagnostics.push({
      level: 'warning',
      code: 'OCR_PIPELINE_PLACEHOLDER_PAGES_USED',
      message: `${pageIndexes.length} placeholder OCR page input(s) planned because PDF bytes were unavailable.`,
    });
  } else if (rasterPlanKind === 'main-thread-raster') {
    diagnostics.push({
      level: 'info',
      code: 'OCR_PIPELINE_MAIN_RASTER_USED',
      message: `${pageIndexes.length} OCR page(s) planned for main-thread batch rasterization.`,
    });
  } else {
    diagnostics.push({
      level: 'info',
      code: 'OCR_PIPELINE_WORKER_RASTER_USED',
      message: `${pageIndexes.length} OCR page(s) planned for worker batch rasterization.`,
    });
  }

  const batchTasks = createOcrBatchTasksFromPageIndexes({
    pageIndexes,
    batchSize,
    idPrefix: `ocr-pipeline-batch-${Date.now()}`,
  });

  diagnostics.push({
    level: 'info',
    code: 'OCR_PIPELINE_BATCH_READY',
    message: `${batchTasks.length} OCR pipeline batch task(s) created.`,
  });

  return {
    resolvedMode,
    rasterPlanKind,
    pageIndexes,
    pageInputs: [],
    batchTasks,
    diagnostics,
  };
}

export async function resolvePipelinePageInputsForBatchPlan(
  input: OcrPipelineBatchPlannerInput & {
    pageIndexes: number[];
    effectiveMode: OcrPipelineMode;
    disposeWorkerClientAfterRun?: boolean;
    workerTimeoutMs?: number;
  },
): Promise<{
  rasterPlanKind: OcrPipelineRasterPlanKind;
  pageInputs: OcrEnginePageInput[];
}> {
  if (input.explicitPages && input.explicitPages.length > 0) {
    return {
      rasterPlanKind: 'explicit-pages',
      pageInputs: filterExplicitPagesByPageIndexes(
        input.explicitPages,
        input.pageIndexes,
      ),
    };
  }

  if (!input.pdfBytes) {
    return {
      rasterPlanKind: 'placeholder-pages',
      pageInputs: createPlaceholderOcrPageInputs(input.pageIndexes),
    };
  }

  const useWorkerRaster = input.effectiveMode === 'worker-raster-worker-ocr';

  const pageInputs = await rasterizeForOcrWithOptionalWorker({
    pdfBytes: input.pdfBytes,
    pageIndexes: input.pageIndexes,
    scale: input.rasterScale,
    maxCanvasPixels: input.maxCanvasPixels,
    preprocessing: input.preprocessing,
    forceOcr: input.forceOcr,
    skipNativePageRaster: true,
    useWorker: useWorkerRaster,
    workerClient: input.rasterWorkerClient,
    disposeClientAfterRun: input.disposeWorkerClientAfterRun ?? !input.rasterWorkerClient,
    requestTimeoutMs: input.workerTimeoutMs,
    signal: input.signal,
    onProgress: input.onRasterProgress,
  });

  return {
    rasterPlanKind: useWorkerRaster
      ? 'worker-raster'
      : 'main-thread-raster',
    pageInputs,
  };
}

export function normalizePipelinePageIndexes(
  pageIndexes: number[],
): number[] {
  return [...new Set(
    pageIndexes.filter((pageIndex) =>
      Number.isInteger(pageIndex) && pageIndex >= 0,
    ),
  )].sort((a, b) => a - b);
}

export function normalizeBatchSize(
  batchSize: number,
): number {
  if (!Number.isFinite(batchSize)) {
    return 1;
  }

  return Math.max(1, Math.floor(batchSize));
}

export function filterExplicitPagesByPageIndexes(
  pages: OcrEnginePageInput[],
  pageIndexes: number[],
): OcrEnginePageInput[] {
  const allowed = new Set(pageIndexes);

  return pages
    .filter((page) => allowed.has(page.pageIndex))
    .sort((a, b) => a.pageIndex - b.pageIndex);
}
