import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  createOcrAbortControllerWithTimeout,
  createOcrExecutionPlan,
  createOcrExecutionPolicy,
  estimateRasterMemoryBytes,
  estimateRasterPixels,
  formatBytes,
  isLowMemoryDevice,
  normalizeRequestedPageIndexes,
  OCR_EXECUTION_PRESETS,
  resolveOcrBatchTimeoutMs,
  runWithOcrTimeout,
} from '../ocrExecutionPolicy';

describe('ocrExecutionPolicy', () => {
  it('creates default balanced policy', () => {
    const policy = createOcrExecutionPolicy();

    expect(policy.preset).toBe('balanced');
    expect(policy.rasterScale).toBe(2.5);
    expect(policy.preprocessing).toEqual({ mode: 'contrast' });
    expect(policy.maxPagesPerJob).toBe(25);
    expect(policy.timeoutMs).toBe(90_000);
    expect(policy.timeoutPerAdditionalPageMs).toBe(18_000);
  });

  it('gives each actual batch a bounded timeout while preserving fixed legacy policies', () => {
    const policy = createOcrExecutionPolicy({ preset: 'ten-page-batch' });
    expect([1, 2, 5, 10].map((pages) => resolveOcrBatchTimeoutMs(policy, pages)))
      .toEqual([300_000, 330_000, 420_000, 570_000]);
    expect(resolveOcrBatchTimeoutMs({ timeoutMs: 300_000 }, 10)).toBe(300_000);
    expect(resolveOcrBatchTimeoutMs({ ...policy, timeoutPerAdditionalPageMs: 0 }, 10)).toBe(300_000);
    expect(resolveOcrBatchTimeoutMs({ ...policy, timeoutMs: 1_790_000 }, 2)).toBe(1_800_000);
    expect(() => resolveOcrBatchTimeoutMs(policy, 0)).toThrow(RangeError);
  });

  it('creates preset policy and clamps custom values', () => {
    const policy = createOcrExecutionPolicy({
      preset: 'accurate',
      rasterScale: 99,
      maxPagesPerJob: 0,
      maxCanvasPixels: 1,
      timeoutMs: 1,
    });

    expect(policy.preset).toBe('accurate');
    expect(policy.rasterScale).toBe(5);
    expect(policy.preprocessing).toEqual({ mode: 'sauvola' });
    expect(policy.maxPagesPerJob).toBe(1);
    expect(policy.maxCanvasPixels).toBe(1_000_000);
    expect(policy.timeoutMs).toBe(5_000);
    expect(policy.timeoutPerAdditionalPageMs).toBe(0);
  });

  it('normalizes requested page indexes', () => {
    expect(
      normalizeRequestedPageIndexes([3, 1, 1, -1, 99, 2], 5),
    ).toEqual([1, 2, 3]);
  });

  it('schedules all requested pages without page-count truncation or large-job override', () => {
    const requested = Array.from({ length: 45 }, (_, index) => index);
    const policy = createOcrExecutionPolicy({
      preset: 'balanced',
      maxPagesPerJob: 2,
      allowLargeJobs: false,
    });

    const plan = createOcrExecutionPlan({
      requestedPageIndexes: requested,
      totalPages: 45,
      policy,
    });

    expect(plan.allowedPageIndexes).toEqual(requested);
    expect(plan.skippedPageIndexes).toEqual([]);
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === 'OCR_PAGE_LIMIT_APPLIED')).toBe(false);
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === 'OCR_LARGE_JOB_BLOCKED')).toBe(false);
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === 'OCR_EXECUTION_READY')).toBe(true);
  });

  it('returns error plan when no valid pages are selected', () => {
    const policy = createOcrExecutionPolicy();

    const plan = createOcrExecutionPlan({
      requestedPageIndexes: [-1, 99],
      totalPages: 2,
      policy,
    });

    expect(plan.allowedPageIndexes).toEqual([]);
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === 'OCR_NO_PAGES_SELECTED')).toBe(true);
  });

  it('estimates raster pixels and memory', () => {
    const pixels = estimateRasterPixels({
      pageIndexes: [0],
      pageSizes: [
        {
          pageIndex: 0,
          width: 100,
          height: 200,
        },
      ],
      rasterScale: 2,
    });

    expect(pixels).toBe(80_000);
    expect(estimateRasterMemoryBytes(pixels)).toBe(320_000);
  });

  it('formats bytes', () => {
    expect(formatBytes(500)).toBe('500 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5 MB');
  });

  it('creates abort controller with timeout', () => {
    vi.useFakeTimers();

    let timedOut = false;

    const abort = createOcrAbortControllerWithTimeout({
      timeoutMs: 1000,
      onTimeout: () => {
        timedOut = true;
      },
    });

    expect(abort.controller.signal.aborted).toBe(false);

    vi.advanceTimersByTime(1000);

    expect(timedOut).toBe(true);
    expect(abort.controller.signal.aborted).toBe(true);

    abort.clear();
    vi.useRealTimers();
  });

  it('runWithOcrTimeout executes task and clears timeout', async () => {
    const result = await runWithOcrTimeout({
      timeoutMs: 1000,
      task: async () => 'done',
    });

    expect(result).toBe('done');
  });

  it('creates ten-page-batch policy and handles multi-page plan', () => {
    const policy = createOcrExecutionPolicy({ preset: 'ten-page-batch' });
    expect(policy.preset).toBe('ten-page-batch');
    expect(policy.rasterScale).toBe(3);
    expect(policy.batchChunkSize).toBe(10);
    expect(policy.allowLargeJobs).toBe(true);
    expect(policy.preprocessing).toEqual({ mode: 'sauvola' });

    const plan = createOcrExecutionPlan({
      requestedPageIndexes: Array.from({ length: 15 }, (_, i) => i),
      totalPages: 15,
      policy,
    });
    expect(plan.allowedPageIndexes.length).toBe(15);
    expect(plan.diagnostics.some((d) => d.message.includes('10-page batch mode active'))).toBe(true);
  });

  it('detects and guards low-memory devices', () => {
    expect(typeof isLowMemoryDevice()).toBe('boolean');

    // Simulate low-memory device
    const originalNavigator = globalThis.navigator;
    try {
      Object.defineProperty(globalThis, 'navigator', {
        value: { deviceMemory: 2, userAgent: 'Android' },
        configurable: true,
      });

      expect(isLowMemoryDevice()).toBe(true);

      const policy = createOcrExecutionPolicy();
      expect(policy.preset).toBe('fast');
      expect(policy.maxCanvasPixels).toBeLessThanOrEqual(8_000_000);

      const plan = createOcrExecutionPlan({
        requestedPageIndexes: [0],
        totalPages: 1,
        policy,
      });
      expect(plan.diagnostics.some((d) => d.code === 'OCR_LOW_MEMORY_GUARD')).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        value: originalNavigator,
        configurable: true,
      });
    }
  });

  it('retains existing execution presets cleanly when no challenger clears the held-out gate', () => {
    expect(Object.keys(OCR_EXECUTION_PRESETS)).toEqual([
      'fast',
      'balanced',
      'accurate',
      'high',
      'ten-page-batch',
    ]);
    expect(OCR_EXECUTION_PRESETS).not.toHaveProperty('book-scan');
  });
});
