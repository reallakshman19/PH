import {
  describe,
  expect,
  it,
} from 'vitest';
import type { OcrDocumentResult } from '../types';
import type { OcrWorkerClient } from '../workers/ocrWorkerClient';
import type { OcrRasterWorkerClient } from '../workers/ocrRasterWorkerClient';
import {
  createOcrExecutionPolicy,
} from '../ocrExecutionPolicy';
import {
  createPlaceholderOcrPageInputs,
} from '../ocrPipelineMode';
import {
  mapFinalDiagnosticsToOcrDiagnostics,
  mergeOcrDocumentResults,
  runFinalOcrIntegrationJob,
} from '../ocrFinalIntegration';

describe('ocrFinalIntegration', () => {
  it('merges OCR document results by page index', () => {
    const merged = mergeOcrDocumentResults({
      documentFingerprint: 'doc-final',
      engineId: 'mock',
      profileId: 'clean-scan',
      results: [
        makeResult('doc-final', [2]),
        makeResult('doc-final', [0, 1]),
      ],
    });

    expect(merged.documentFingerprint).toBe('doc-final');
    expect(merged.pages.map((page) => page.pageIndex)).toEqual([0, 1, 2]);
  });

  it('maps final diagnostics to OCR diagnostics', () => {
    const diagnostics = mapFinalDiagnosticsToOcrDiagnostics([
      {
        level: 'info',
        code: 'OCR_FINAL_RESULT_MERGED',
        message: 'Merged.',
      },
    ]);

    expect(diagnostics).toEqual([
      {
        level: 'info',
        code: 'OCR_FINAL_RESULT_MERGED',
        message: 'Merged.',
      },
    ]);
  });

  it('runs final integration job with explicit pages and worker OCR', async () => {
    const workerClient = makeWorkerClient();

    const diagnostics: string[] = [];
    const batchStatuses: string[] = [];

    const result = await runFinalOcrIntegrationJob({
      id: 'final-job-1',
      documentFingerprint: 'doc-final',
      engineId: 'mock',
      requestedProfileId: 'clean-scan',
      mode: 'worker-ocr',
      capabilities: {
        workerSupported: true,
        ocrWorkerSupported: true,
        rasterWorkerSupported: true,
      },
      explicitPages: createPlaceholderOcrPageInputs([0, 1, 2]),
      requestedPageIndexes: [0, 1, 2],
      totalPages: 3,
      policy: createOcrExecutionPolicy({
        maxPagesPerJob: 5,
      }),
      batchSize: 2,
      workerClient,
      onDiagnostic: (diagnostic) => {
        diagnostics.push(diagnostic.code);
      },
      onBatchSnapshot: (snapshot) => {
        batchStatuses.push(snapshot.status);
      },
    });

    expect(result.mode).toBe('worker-ocr');
    expect(result.result.documentFingerprint).toBe('doc-final');
    expect(result.result.pages.map((page) => page.pageIndex)).toEqual([0, 1, 2]);
    expect(result.batchPlan.batchTasks).toHaveLength(2);
    expect(result.batchSnapshot.status).toBe('completed');
    expect(diagnostics).toContain('OCR_FINAL_EXECUTION_PLAN_READY');
    expect(diagnostics).toContain('OCR_FINAL_RESULT_MERGED');
    expect(batchStatuses.length).toBeGreaterThan(0);
  });

  it('recognizes all requested pages using the ten-page batch policy without a caller override', async () => {
    const pageIndexes = Array.from({ length: 11 }, (_, index) => index);
    const result = await runFinalOcrIntegrationJob({
      id: 'final-ten-page-batch',
      documentFingerprint: 'doc-final-batch',
      engineId: 'mock',
      requestedProfileId: 'clean-scan',
      mode: 'worker-ocr',
      capabilities: {
        workerSupported: true,
        ocrWorkerSupported: true,
        rasterWorkerSupported: true,
      },
      explicitPages: createPlaceholderOcrPageInputs(pageIndexes),
      requestedPageIndexes: pageIndexes,
      totalPages: pageIndexes.length,
      policy: createOcrExecutionPolicy({ preset: 'ten-page-batch' }),
      workerClient: makeWorkerClient(),
    });

    expect(result.batchPlan.batchTasks.map((task) => task.pageIndexes)).toEqual([
      pageIndexes.slice(0, 10),
      [10],
    ]);
    expect(result.result.pages.map((page) => page.pageIndex)).toEqual(pageIndexes);
  });

  it('runs final integration job with worker raster and worker OCR', async () => {
    const rasterClient = {
      async rasterizePages(payload) {
        return createPlaceholderOcrPageInputs(payload.pageIndexes);
      },
      dispose() {
        return undefined;
      },
    } satisfies Pick<OcrRasterWorkerClient, 'rasterizePages' | 'dispose'>;

    const workerClient = makeWorkerClient();

    const result = await runFinalOcrIntegrationJob({
      id: 'final-job-worker-raster',
      documentFingerprint: 'doc-final-raster',
      engineId: 'mock',
      requestedProfileId: 'clean-scan',
      mode: 'worker-raster-worker-ocr',
      capabilities: {
        workerSupported: true,
        ocrWorkerSupported: true,
        rasterWorkerSupported: true,
      },
      pdfBytes: new Uint8Array([1, 2, 3]),
      requestedPageIndexes: [0, 1],
      totalPages: 2,
      policy: createOcrExecutionPolicy({
        rasterScale: 2,
        maxPagesPerJob: 5,
      }),
      batchSize: 1,
      rasterWorkerClient: rasterClient,
      workerClient,
    });

    expect(result.mode).toBe('worker-raster-worker-ocr');
    expect(result.batchPlan.rasterPlanKind).toBe('worker-raster');
    expect(result.result.pages.map((page) => page.pageIndex)).toEqual([0, 1]);
  });

  it('schedules all requested pages without page-count truncation even when legacy limits are passed', async () => {
    const result = await runFinalOcrIntegrationJob({
      id: 'final-job-no-limit',
      documentFingerprint: 'doc-final-limit',
      engineId: 'mock',
      requestedProfileId: 'clean-scan',
      mode: 'worker-ocr',
      capabilities: {
        workerSupported: true,
        ocrWorkerSupported: true,
        rasterWorkerSupported: true,
      },
      explicitPages: createPlaceholderOcrPageInputs([0, 1, 2]),
      requestedPageIndexes: [0, 1, 2],
      totalPages: 3,
      policy: createOcrExecutionPolicy({
        maxPagesPerJob: 1,
        allowLargeJobs: false,
      }),
      batchSize: 2,
      workerClient: makeWorkerClient(),
    });

    expect(result.result.pages.map((page) => page.pageIndex)).toEqual([0, 1, 2]);
    expect(result.batchPlan.batchTasks).toHaveLength(2);
  });

  it('throws when execution plan has no valid pages', async () => {
    await expect(
      runFinalOcrIntegrationJob({
        id: 'final-job-empty',
        documentFingerprint: 'doc-empty',
        engineId: 'mock',
        requestedProfileId: 'clean-scan',
        mode: 'worker-ocr',
        explicitPages: [],
        requestedPageIndexes: [-1],
        totalPages: 1,
        policy: createOcrExecutionPolicy(),
        workerClient: makeWorkerClient(),
      }),
    ).rejects.toThrow('No valid OCR pages were selected');
  });

  it('completes recognition and cleanup of batch 1 before rasterizing batch 2 and bounds peak live rasters', async () => {
    const timeline: string[] = [];
    const seenWorkerTimeouts: Array<number | undefined> = [];

    const rasterClient = {
      async rasterizePages(payload) {
        timeline.push(`raster:${payload.pageIndexes.join(',')}`);
        return payload.pageIndexes.map((pageIndex) => ({
          pageIndex,
          imageBytes: new Uint8Array(64),
          width: 4,
          height: 4,
          imageCount: 1,
        }));
      },
      dispose() {
        timeline.push('dispose-injected-raster');
      },
    } satisfies Pick<OcrRasterWorkerClient, 'rasterizePages' | 'dispose'>;

    const workerClient = {
      async recognizePages(payload, options) {
        timeline.push(`recognize:${payload.pages.map((p) => p.pageIndex).join(',')}`);
        seenWorkerTimeouts.push(options?.requestTimeoutMs);
        const pages = payload.pages.map((page) => makeUsablePage(page.pageIndex, `Text ${page.pageIndex + 1}`));
        return {
          documentFingerprint: payload.documentFingerprint,
          createdAt: '2026-01-01T00:00:00.000Z',
          engineId: payload.engineId,
          profileId: payload.profileId,
          pages,
          diagnostics: [],
        };
      },
      dispose() {
        timeline.push('dispose-injected-ocr');
      },
    } satisfies Pick<OcrWorkerClient, 'recognizePages' | 'dispose'>;

    const result = await runFinalOcrIntegrationJob({
      id: 'final-sequence-test',
      documentFingerprint: 'doc-seq',
      engineId: 'mock',
      requestedProfileId: 'clean-scan',
      mode: 'worker-raster-worker-ocr',
      capabilities: {
        workerSupported: true,
        ocrWorkerSupported: true,
        rasterWorkerSupported: true,
      },
      pdfBytes: new Uint8Array([1, 2, 3]),
      requestedPageIndexes: [0, 1, 2, 3, 4],
      totalPages: 5,
      policy: createOcrExecutionPolicy({
        preset: 'balanced',
        timeoutMs: 25_000,
      }),
      batchSize: 2,
      rasterWorkerClient: rasterClient,
      workerClient,
      onIncrementalResult: (doc) => {
        timeline.push(`incremental:${doc.pages.map((p) => p.pageIndex).join(',')}`);
      },
    });

    expect(timeline).toEqual([
      'raster:0,1',
      'recognize:0,1',
      'incremental:0,1',
      'raster:2,3',
      'recognize:2,3',
      'incremental:0,1,2,3',
      'raster:4',
      'recognize:4',
      'incremental:0,1,2,3,4',
    ]);
    expect(timeline).not.toContain('dispose-injected-raster');
    expect(timeline).not.toContain('dispose-injected-ocr');
    expect(result.telemetry.peakSimultaneousRasterPages).toBe(2);
    expect(result.telemetry.peakSimultaneousRasterBytes).toBe(128);
    expect(result.telemetry.currentLiveRasterBytes).toBe(0);
    expect(result.telemetry.batchesMeasured.every((b) => b.cleanedBeforeNextBatch)).toBe(true);
    expect(seenWorkerTimeouts.every((timeout) => (timeout ?? 0) > 25_000)).toBe(true);
    expect(result.result.coverage?.counts).toMatchObject({
      requested: 5,
      completed: 5,
      incomplete: 0,
      usable: 5,
    });
  });

  it('handles already-cancelled runs with zero raster or recognition work', async () => {
    const controller = new AbortController();
    controller.abort();

    let rasterCalls = 0;
    let ocrCalls = 0;

    const result = await runFinalOcrIntegrationJob({
      id: 'final-pre-aborted',
      documentFingerprint: 'doc-pre-abort',
      engineId: 'mock',
      requestedProfileId: 'clean-scan',
      mode: 'worker-raster-worker-ocr',
      capabilities: {
        workerSupported: true,
        ocrWorkerSupported: true,
        rasterWorkerSupported: true,
      },
      pdfBytes: new Uint8Array([1, 2, 3]),
      requestedPageIndexes: [0, 1],
      totalPages: 2,
      policy: createOcrExecutionPolicy(),
      signal: controller.signal,
      rasterWorkerClient: {
        async rasterizePages(payload) {
          rasterCalls += 1;
          return createPlaceholderOcrPageInputs(payload.pageIndexes);
        },
        dispose() {
          return undefined;
        },
      },
      workerClient: {
        async recognizePages(payload) {
          ocrCalls += 1;
          return makeResult(payload.documentFingerprint, []);
        },
        dispose() {
          return undefined;
        },
      },
    });

    expect(rasterCalls).toBe(0);
    expect(ocrCalls).toBe(0);
    expect(result.cancelled).toBe(true);
    expect(result.result.pages).toEqual([]);
    expect(result.result.coverage?.terminalState).toBe('cancelled');
    expect(result.result.coverage?.counts.cancelled).toBe(2);
  });

  it('aborts during rasterization of batch 2 and preserves already-settled batch 1', async () => {
    const controller = new AbortController();
    let recognizeCalls = 0;

    const result = await runFinalOcrIntegrationJob({
      id: 'final-mid-raster-cancel',
      documentFingerprint: 'doc-mid-cancel',
      engineId: 'mock',
      requestedProfileId: 'clean-scan',
      mode: 'worker-raster-worker-ocr',
      capabilities: {
        workerSupported: true,
        ocrWorkerSupported: true,
        rasterWorkerSupported: true,
      },
      pdfBytes: new Uint8Array([1, 2, 3]),
      requestedPageIndexes: [0, 1, 2, 3],
      totalPages: 4,
      batchSize: 2,
      policy: createOcrExecutionPolicy(),
      signal: controller.signal,
      rasterWorkerClient: {
        async rasterizePages(payload) {
          if (payload.pageIndexes.includes(2)) {
            controller.abort();
          }
          return createPlaceholderOcrPageInputs(payload.pageIndexes);
        },
        dispose() {
          return undefined;
        },
      },
      workerClient: {
        async recognizePages(payload) {
          recognizeCalls += 1;
          return {
            documentFingerprint: payload.documentFingerprint,
            createdAt: '2026-01-01T00:00:00.000Z',
            engineId: payload.engineId,
            profileId: payload.profileId,
            pages: payload.pages.map((p) => makeUsablePage(p.pageIndex, `Settled ${p.pageIndex + 1}`)),
            diagnostics: [],
          };
        },
        dispose() {
          return undefined;
        },
      },
    });

    expect(recognizeCalls).toBe(1);
    expect(result.cancelled).toBe(true);
    expect(result.result.pages.map((p) => p.pageIndex)).toEqual([0, 1]);
    expect(result.result.coverage?.counts.completed).toBe(2);
    expect(result.result.coverage?.counts.cancelled).toBe(2);
  });

  it('recovers later batches when one batch hits preset per-batch timeout and retries only incomplete pages', async () => {
    const incrementalSnapshots: number[] = [];
    const baseRun = await runFinalOcrIntegrationJob({
      id: 'final-timeout-recovery',
      documentFingerprint: 'doc-timeout',
      pageIdsByIndex: ['pid-0', 'pid-1', 'pid-2', 'pid-3', 'pid-4', 'pid-5'],
      engineId: 'mock',
      requestedProfileId: 'clean-scan',
      mode: 'worker-ocr',
      capabilities: {
        workerSupported: true,
        ocrWorkerSupported: true,
        rasterWorkerSupported: true,
      },
      explicitPages: createPlaceholderOcrPageInputs([0, 1, 2, 3, 4, 5]),
      requestedPageIndexes: [0, 1, 2, 3, 4, 5],
      totalPages: 6,
      batchSize: 2,
      policy: {
        ...createOcrExecutionPolicy(),
        timeoutMs: 30,
      },
      workerClient: {
        async recognizePages(payload) {
          if (payload.pages.some((p) => p.pageIndex === 2)) {
            await new Promise((resolve) => setTimeout(resolve, 120));
          }
          return {
            documentFingerprint: payload.documentFingerprint,
            createdAt: '2026-01-01T00:00:00.000Z',
            engineId: payload.engineId,
            profileId: payload.profileId,
            pages: payload.pages.map((p) => makeUsablePage(p.pageIndex, `Page ${p.pageIndex + 1} text`)),
            diagnostics: [],
          };
        },
        dispose() {
          return undefined;
        },
      },
      onIncrementalResult: (doc) => {
        incrementalSnapshots.push(doc.coverage?.counts.usable ?? 0);
      },
    });

    expect(baseRun.cancelled).toBe(false);
    expect(baseRun.result.pages.map((p) => p.pageIndex)).toEqual([0, 1, 4, 5]);
    expect(baseRun.result.coverage?.counts).toMatchObject({
      requested: 6,
      completed: 4,
      timedOut: 2,
      incomplete: 2,
      usable: 4,
    });
    expect(incrementalSnapshots.length).toBeGreaterThanOrEqual(2);

    const incompleteIndexes = baseRun.result.coverage?.outcomes
      .filter((o) => o.status !== 'completed' && o.status !== 'blank')
      .map((o) => o.pageIndex) ?? [];
    expect(incompleteIndexes).toEqual([2, 3]);

    const retriedPagesSeen: number[] = [];
    const retryRun = await runFinalOcrIntegrationJob({
      id: 'final-timeout-retry',
      documentFingerprint: 'doc-timeout',
      pageIdsByIndex: ['pid-0', 'pid-1', 'pid-2', 'pid-3', 'pid-4', 'pid-5'],
      existingResult: baseRun.result,
      engineId: 'mock',
      requestedProfileId: 'clean-scan',
      mode: 'worker-ocr',
      capabilities: {
        workerSupported: true,
        ocrWorkerSupported: true,
        rasterWorkerSupported: true,
      },
      explicitPages: createPlaceholderOcrPageInputs([0, 1, 2, 3, 4, 5]),
      requestedPageIndexes: incompleteIndexes,
      totalPages: 6,
      batchSize: 2,
      policy: createOcrExecutionPolicy(),
      workerClient: {
        async recognizePages(payload) {
          retriedPagesSeen.push(...payload.pages.map((p) => p.pageIndex));
          return {
            documentFingerprint: payload.documentFingerprint,
            createdAt: '2026-01-01T00:00:00.000Z',
            engineId: payload.engineId,
            profileId: payload.profileId,
            pages: payload.pages.map((p) => makeUsablePage(p.pageIndex, `Recovered ${p.pageIndex + 1}`)),
            diagnostics: [],
          };
        },
        dispose() {
          return undefined;
        },
      },
    });

    expect(retriedPagesSeen).toEqual([2, 3]);
    expect(retryRun.result.pages.map((p) => p.pageIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(retryRun.result.coverage?.counts).toMatchObject({
      requested: 6,
      completed: 6,
      incomplete: 0,
      usable: 6,
    });
    expect(retryRun.result.coverage?.outcomes.find((o) => o.pageIndex === 2)?.pageId).toBe('pid-2');
  });

  it('tracks native text as completed, known blank as blank, and unknown empty OCR as failed', async () => {
    const pages = [
      {
        ...createPlaceholderOcrPageInputs([0])[0],
        nativeText: 'Born digital text on page 1',
      },
      {
        ...createPlaceholderOcrPageInputs([1])[0],
        isBlank: true,
      },
      createPlaceholderOcrPageInputs([2])[0],
    ];

    const result = await runFinalOcrIntegrationJob({
      id: 'final-coverage-types',
      documentFingerprint: 'doc-cov-types',
      engineId: 'mock',
      requestedProfileId: 'clean-scan',
      mode: 'worker-ocr',
      capabilities: {
        workerSupported: true,
        ocrWorkerSupported: true,
        rasterWorkerSupported: true,
      },
      explicitPages: pages,
      requestedPageIndexes: [0, 1, 2],
      totalPages: 3,
      policy: createOcrExecutionPolicy(),
      workerClient: {
        async recognizePages(payload) {
          return {
            documentFingerprint: payload.documentFingerprint,
            createdAt: '2026-01-01T00:00:00.000Z',
            engineId: payload.engineId,
            profileId: payload.profileId,
            pages: [
              {
                ...makeUsablePage(0, 'Born digital text on page 1'),
                pageType: 'bornDigital',
                diagnostics: [{ level: 'info', code: 'PAGE_SKIPPED_BORN_DIGITAL', message: 'Native text' }],
              },
              {
                ...makePage(1),
                status: 'skipped',
                isBlankPage: true,
                diagnostics: [{ level: 'info', code: 'PAGE_KNOWN_BLANK', message: 'Blank' }],
              },
              makePage(2), // unknown content empty OCR -> failed
            ],
            diagnostics: [],
          };
        },
        dispose() {
          return undefined;
        },
      },
    });

    expect(result.result.coverage?.outcomes.map((o) => [o.pageIndex, o.status, o.sourceKind])).toEqual([
      [0, 'completed', 'native-text'],
      [1, 'blank', 'blank-page'],
      [2, 'failed', 'ocr'],
    ]);
    expect(result.result.coverage?.counts).toMatchObject({
      requested: 3,
      completed: 1,
      blank: 1,
      failed: 1,
      incomplete: 1,
      usable: 2,
    });
  });
});

function makeUsablePage(pageIndex: number, text: string) {
  return {
    ...makePage(pageIndex),
    words: [
      {
        id: `w-${pageIndex}-0`,
        pageIndex,
        text,
        normalizedText: text.toLowerCase(),
        confidence: 0.95,
        bbox: { x: 10, y: 10, width: 100, height: 20 },
      },
    ],
    blocks: [
      {
        id: `b-${pageIndex}-0`,
        type: 'paragraph' as const,
        text,
        rect: { x: 10, y: 10, width: 100, height: 20 },
      },
    ],
  };
}

function makeWorkerClient(): Pick<OcrWorkerClient, 'recognizePages' | 'dispose'> {
  return {
    async recognizePages(payload, options) {
      options?.onProgress?.({
        status: 'running',
        completedPages: 0,
        totalPages: payload.pages.length,
        message: 'Worker OCR running.',
      });

      return makeResult(
        payload.documentFingerprint,
        payload.pages.map((page) => page.pageIndex),
      );
    },
    dispose() {
      return undefined;
    },
  };
}

function makeResult(
  documentFingerprint: string,
  pageIndexes: number[],
 ): OcrDocumentResult {
  return {
    documentFingerprint,
    createdAt: '2026-01-01T00:00:00.000Z',
    engineId: 'mock',
    profileId: 'clean-scan',
    pages: pageIndexes.map((pageIndex) => makePage(pageIndex)),
    diagnostics: [],
  };
}

function makePage(pageIndex: number) {
  return {
    pageIndex,
    pageNumber: pageIndex + 1,
    status: 'success' as const,
    pageType: 'scanned' as const,
    orientationDeg: 0,
    languageHints: ['eng'],
    width: 595,
    height: 842,
    words: [],
    lines: [],
    blocks: [],
    diagnostics: [],
  };
}
