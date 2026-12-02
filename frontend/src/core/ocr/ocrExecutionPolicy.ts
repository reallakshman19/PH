import type { OcrPreprocessingOptions } from './preprocessing/ocrImagePreprocessor';

export const OCR_MIN_BATCH_TIMEOUT_MS = 5_000;
export const OCR_MAX_BATCH_TIMEOUT_MS = 1_800_000;

export type OcrExecutionScalePreset =
  | 'fast'
  | 'balanced'
  | 'accurate'
  | 'high'
  | 'ten-page-batch';

export class OcrBatchTimeoutError extends Error {
  readonly timeoutMs: number;
  readonly pageIndexes: number[];

  constructor(timeoutMs: number, pageIndexes: readonly number[] = []) {
    super(`OCR batch timed out after ${Math.round(timeoutMs / 1000)} seconds.`);
    this.name = 'OcrBatchTimeoutError';
    this.timeoutMs = timeoutMs;
    this.pageIndexes = [...pageIndexes];
  }
}

export interface OcrExecutionPolicy {
  preset: OcrExecutionScalePreset;
  rasterScale: number;
  /** @deprecated Truncation is removed from normal workflows; kept only for legacy schema compatibility. */
  maxPagesPerJob: number;
  maxCanvasPixels: number;
  /** First-page allowance. Older policies with no additional allowance retain a fixed deadline. */
  timeoutMs: number;
  timeoutPerAdditionalPageMs?: number;
  /** @deprecated Large-job override is removed from normal workflows; kept only for legacy schema compatibility. */
  allowLargeJobs: boolean;
  batchChunkSize?: number;
  preprocessing?: OcrPreprocessingOptions;
  multiPass?: boolean;
  domainLexicon?: 'general' | 'engineering' | 'none';
  preserveInterwordSpaces?: boolean;
  languageHints?: string[];
}

export interface OcrExecutionPolicyInput {
  preset?: OcrExecutionScalePreset;
  rasterScale?: number;
  maxPagesPerJob?: number;
  maxCanvasPixels?: number;
  timeoutMs?: number;
  timeoutPerAdditionalPageMs?: number;
  allowLargeJobs?: boolean;
  batchChunkSize?: number;
  preprocessing?: OcrPreprocessingOptions;
  multiPass?: boolean;
  domainLexicon?: 'general' | 'engineering' | 'none';
  preserveInterwordSpaces?: boolean;
  languageHints?: string[];
}

export interface OcrExecutionPageSize {
  pageIndex: number;
  width: number;
  height: number;
}

export interface OcrExecutionPlanInput {
  requestedPageIndexes: number[];
  totalPages: number;
  policy: OcrExecutionPolicy;
  pageSizes?: OcrExecutionPageSize[];
}

export interface OcrExecutionPlan {
  policy: OcrExecutionPolicy;
  requestedPageIndexes: number[];
  allowedPageIndexes: number[];
  skippedPageIndexes: number[];
  estimatedRasterPixels: number;
  estimatedRasterMemoryBytes: number;
  diagnostics: OcrExecutionDiagnostic[];
}

export interface OcrExecutionDiagnostic {
  level: 'info' | 'warning' | 'error';
  code:
    | 'OCR_EXECUTION_READY'
    | 'OCR_NO_PAGES_SELECTED'
    | 'OCR_PAGE_LIMIT_APPLIED'
    | 'OCR_PAGE_INDEX_OUT_OF_RANGE'
    | 'OCR_LARGE_JOB_BLOCKED'
    | 'OCR_RASTER_MEMORY_HIGH'
    | 'OCR_LOW_MEMORY_GUARD'
    | 'OCR_TIMEOUT_ENABLED'
    | 'OCR_CANCELLED'
    | 'OCR_TIMEOUT_REACHED';
  message: string;
}

export const OCR_EXECUTION_PRESETS: Record<OcrExecutionScalePreset, OcrExecutionPolicy> = {
  fast: {
    preset: 'fast',
    rasterScale: 1.5,
    maxPagesPerJob: 10,
    maxCanvasPixels: 8_000_000,
    timeoutMs: 45_000,
    allowLargeJobs: false,
    batchChunkSize: 5,
    preprocessing: { mode: 'contrast' },
    multiPass: false,
    domainLexicon: 'general',
    preserveInterwordSpaces: true,
  },
  balanced: {
    preset: 'balanced',
    rasterScale: 2.5,
    maxPagesPerJob: 25,
    maxCanvasPixels: 16_000_000,
    timeoutMs: 90_000,
    allowLargeJobs: false,
    batchChunkSize: 5,
    preprocessing: { mode: 'contrast' },
    multiPass: true,
    domainLexicon: 'general',
    preserveInterwordSpaces: true,
  },
  accurate: {
    preset: 'accurate',
    rasterScale: 4.1667,
    maxPagesPerJob: 40,
    maxCanvasPixels: 24_000_000,
    timeoutMs: 150_000,
    allowLargeJobs: false,
    batchChunkSize: 5,
    preprocessing: { mode: 'sauvola' },
    multiPass: true,
    domainLexicon: 'engineering',
    preserveInterwordSpaces: true,
  },
  high: {
    preset: 'high',
    rasterScale: 4.1667,
    maxPagesPerJob: 60,
    maxCanvasPixels: 32_000_000,
    timeoutMs: 240_000,
    allowLargeJobs: false,
    batchChunkSize: 5,
    preprocessing: { mode: 'sauvola' },
    multiPass: true,
    domainLexicon: 'engineering',
    preserveInterwordSpaces: true,
  },
  'ten-page-batch': {
    preset: 'ten-page-batch',
    rasterScale: 3,
    maxPagesPerJob: 10,
    maxCanvasPixels: 24_000_000,
    timeoutMs: 300_000,
    allowLargeJobs: true,
    batchChunkSize: 10,
    preprocessing: { mode: 'sauvola' },
    multiPass: true,
    domainLexicon: 'engineering',
    preserveInterwordSpaces: true,
  },
};

export function isLowMemoryDevice(): boolean {
  if (typeof navigator !== 'undefined') {
    const nav = navigator as unknown as { deviceMemory?: number; userAgent?: string };
    if (typeof nav.deviceMemory === 'number' && nav.deviceMemory < 4) {
      return true;
    }
    if (typeof nav.userAgent === 'string' && /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(nav.userAgent)) {
      return true;
    }
  }
  return false;
}

export function createOcrExecutionPolicy(
  input: OcrExecutionPolicyInput = {},
): OcrExecutionPolicy {
  const isLowMem = isLowMemoryDevice();
  const defaultPreset: OcrExecutionScalePreset = isLowMem ? 'fast' : 'balanced';
  const base = OCR_EXECUTION_PRESETS[input.preset ?? defaultPreset];
  const maxPixelsCap = isLowMem ? 8_000_000 : 64_000_000;
  const maxCanvasPixels = Math.min(
    maxPixelsCap,
    Math.max(1_000_000, Math.floor(input.maxCanvasPixels ?? base.maxCanvasPixels)),
  );
  const presetAdditionalPageMs = Math.round(base.timeoutMs / (base.batchChunkSize ?? 1) / 1000) * 1000;
  const requestedAdditionalPageMs = input.timeoutPerAdditionalPageMs ?? (input.timeoutMs === undefined ? presetAdditionalPageMs : 0);

  return {
    ...base,
    ...input,
    preset: input.preset ?? base.preset,
    rasterScale: clampNumber(input.rasterScale ?? base.rasterScale, 0.5, 5),
    maxPagesPerJob: Math.max(1, Math.floor(input.maxPagesPerJob ?? base.maxPagesPerJob)),
    maxCanvasPixels,
    timeoutMs: normalizeOcrTimeout(input.timeoutMs ?? base.timeoutMs, OCR_MIN_BATCH_TIMEOUT_MS, base.timeoutMs),
    timeoutPerAdditionalPageMs: normalizeOcrTimeout(requestedAdditionalPageMs, 0, 0),
    allowLargeJobs: input.allowLargeJobs ?? base.allowLargeJobs,
    batchChunkSize: input.batchChunkSize ?? base.batchChunkSize,
    preprocessing: input.preprocessing ?? base.preprocessing,
    multiPass: input.multiPass ?? base.multiPass,
    domainLexicon: input.domainLexicon ?? base.domainLexicon,
    preserveInterwordSpaces: input.preserveInterwordSpaces ?? base.preserveInterwordSpaces,
    languageHints: input.languageHints ?? base.languageHints ?? ['eng'],
  };
}

function normalizeOcrTimeout(value: number, minimumMs: number, fallbackMs: number): number {
  return Number.isFinite(value)
    ? Math.min(OCR_MAX_BATCH_TIMEOUT_MS, Math.max(minimumMs, Math.floor(value)))
    : fallbackMs;
}

export function resolveOcrBatchTimeoutMs(
  policy: Pick<OcrExecutionPolicy, 'timeoutMs' | 'timeoutPerAdditionalPageMs'>,
  batchPageCount: number,
): number {
  if (!Number.isSafeInteger(batchPageCount) || batchPageCount < 1) {
    throw new RangeError('OCR batch size must be a positive integer.');
  }
  const firstPageMs = normalizeOcrTimeout(policy.timeoutMs, 1, OCR_MIN_BATCH_TIMEOUT_MS);
  const additionalPageMs = normalizeOcrTimeout(policy.timeoutPerAdditionalPageMs ?? 0, 0, 0);
  return Math.min(OCR_MAX_BATCH_TIMEOUT_MS, firstPageMs + (batchPageCount - 1) * additionalPageMs);
}

export function createOcrExecutionPlan(
  input: OcrExecutionPlanInput,
): OcrExecutionPlan {
  const requestedPageIndexes = normalizeRequestedPageIndexes(input.requestedPageIndexes, input.totalPages);
  const diagnostics: OcrExecutionDiagnostic[] = [];

  const outOfRangePageIndexes = input.requestedPageIndexes.filter(
    (pageIndex) =>
      !Number.isInteger(pageIndex)
      || pageIndex < 0
      || pageIndex >= input.totalPages,
  );

  if (outOfRangePageIndexes.length > 0) {
    diagnostics.push({
      level: 'warning',
      code: 'OCR_PAGE_INDEX_OUT_OF_RANGE',
      message: `${outOfRangePageIndexes.length} OCR page index(es) were outside the document range and skipped.`,
    });
  }

  if (requestedPageIndexes.length === 0) {
    diagnostics.push({
      level: 'error',
      code: 'OCR_NO_PAGES_SELECTED',
      message: 'No valid OCR pages were selected.',
    });

    return {
      policy: input.policy,
      requestedPageIndexes,
      allowedPageIndexes: [],
      skippedPageIndexes: [],
      estimatedRasterPixels: 0,
      estimatedRasterMemoryBytes: 0,
      diagnostics,
    };
  }

  const allowedPageIndexes = requestedPageIndexes;
  const skippedPageIndexes: number[] = [];
  const batchSize = normalizeBatchChunkSize(
    input.policy.batchChunkSize ?? (input.policy.preset === 'ten-page-batch' ? 10 : 5),
  );

  if (requestedPageIndexes.length > batchSize) {
    diagnostics.push({
      level: 'info',
      code: 'OCR_EXECUTION_READY',
      message: input.policy.preset === 'ten-page-batch'
        ? `10-page batch mode active: processing ${allowedPageIndexes.length} page(s) in batches of up to ${batchSize}.`
        : `Batch OCR active: processing ${allowedPageIndexes.length} page(s) sequentially in batches of up to ${batchSize}.`,
    });
  }

  const estimatedRasterPixels = estimateRasterPixels({
    pageIndexes: allowedPageIndexes,
    pageSizes: input.pageSizes,
    rasterScale: input.policy.rasterScale,
  });

  const estimatedRasterMemoryBytes = estimateRasterMemoryBytes(estimatedRasterPixels);

  if (estimatedRasterMemoryBytes > 512 * 1024 * 1024) {
    diagnostics.push({
      level: 'warning',
      code: 'OCR_RASTER_MEMORY_HIGH',
      message: `Estimated OCR raster memory is high: ${formatBytes(estimatedRasterMemoryBytes)}.`,
    });
  }

  if (isLowMemoryDevice()) {
    diagnostics.push({
      level: 'info',
      code: 'OCR_LOW_MEMORY_GUARD',
      message: 'Low-memory device detected; raster memory capped for safety.',
    });
  }

  const additionalSeconds = (input.policy.timeoutPerAdditionalPageMs ?? 0) / 1000;
  const firstPageSeconds = input.policy.timeoutMs / 1000;
  diagnostics.push({
    level: 'info',
    code: 'OCR_TIMEOUT_ENABLED',
    message: additionalSeconds > 0
      ? `OCR batch timeout starts at ${firstPageSeconds} seconds, plus ${additionalSeconds} for each additional page (maximum ${OCR_MAX_BATCH_TIMEOUT_MS / 1000} seconds).`
      : `OCR batch timeout is ${firstPageSeconds} seconds.`,
  });

  if (!diagnostics.some((diagnostic) => diagnostic.level === 'error')) {
    diagnostics.push({
      level: 'info',
      code: 'OCR_EXECUTION_READY',
      message: `${allowedPageIndexes.length} OCR page(s) ready for execution.`,
    });
  }

  return {
    policy: input.policy,
    requestedPageIndexes,
    allowedPageIndexes,
    skippedPageIndexes,
    estimatedRasterPixels,
    estimatedRasterMemoryBytes,
    diagnostics,
  };
}

export function normalizeRequestedPageIndexes(
  pageIndexes: number[],
  totalPages: number,
): number[] {
  return [...new Set(
    pageIndexes.filter((pageIndex) =>
      Number.isInteger(pageIndex)
      && pageIndex >= 0
      && pageIndex < totalPages,
    ),
  )].sort((a, b) => a - b);
}

export function estimateRasterPixels(input: {
  pageIndexes: number[];
  pageSizes?: OcrExecutionPageSize[];
  rasterScale: number;
}): number {
  const fallbackWidth = 595;
  const fallbackHeight = 842;

  return input.pageIndexes.reduce((sum, pageIndex) => {
    const size = input.pageSizes?.find((page) => page.pageIndex === pageIndex);

    const width = size?.width ?? fallbackWidth;
    const height = size?.height ?? fallbackHeight;

    return sum + Math.ceil(width * height * input.rasterScale * input.rasterScale);
  }, 0);
}

export function estimateRasterMemoryBytes(
  rasterPixels: number,
): number {
  return rasterPixels * 4;
}

export function formatBytes(
  bytes: number,
): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }

  if (bytes < 1024 * 1024 * 1024) {
    return `${Math.round(bytes / (1024 * 1024))} MB`;
  }

  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function createOcrAbortControllerWithTimeout(input: {
  timeoutMs: number;
  onTimeout?: () => void;
}): {
  controller: AbortController;
  cancel: () => void;
  clear: () => void;
} {
  const controller = new AbortController();

  const timeoutId = window.setTimeout(() => {
    input.onTimeout?.();
    controller.abort();
  }, input.timeoutMs);

  return {
    controller,
    cancel: () => {
      controller.abort();
      window.clearTimeout(timeoutId);
    },
    clear: () => {
      window.clearTimeout(timeoutId);
    },
  };
}

export async function runWithOcrTimeout<T>(
  input: {
    timeoutMs: number;
    task: (signal: AbortSignal) => Promise<T>;
  },
): Promise<T> {
  const timeout = createOcrAbortControllerWithTimeout({
    timeoutMs: input.timeoutMs,
  });

  try {
    return await input.task(timeout.controller.signal);
  } finally {
    timeout.clear();
  }
}

export function isAbortError(
  error: unknown,
): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
    || error instanceof Error && /cancel|abort/i.test(error.message);
}

function clampNumber(
  value: number,
  min: number,
  max: number,
): number {
  if (!Number.isFinite(value)) {
    return min;
  }

  return Math.max(min, Math.min(value, max));
}

function normalizeBatchChunkSize(value: number): number {
  if (!Number.isFinite(value)) {
    return 5;
  }
  return Math.max(1, Math.floor(value));
}
