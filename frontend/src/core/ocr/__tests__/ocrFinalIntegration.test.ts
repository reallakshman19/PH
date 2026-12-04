import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { OcrDocumentResult } from '../types';
import { prepareOcrSubsetReread } from '../ocrCoverage';
import type { OcrWorkerClient } from '../workers/ocrWorkerClient';
import { recognizePagesWithProgress } from '../workers/ocrWorkerEntrypoint';
import { mockOcrEngine } from '../engines/mockOcrEngine';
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

  it.each(['main', 'worker-ocr'] as const)('sends page policy recognition settings to the recognizer in %s mode', async mode => {
    const recognize = vi.spyOn(mockOcrEngine, 'recognize');
    const workerClient: Pick<OcrWorkerClient, 'recognizePages' | 'dispose'> = {
      recognizePages(payload) {
        return recognizePagesWithProgress({
          payload,
          engine: mockOcrEngine,
          signal: new AbortController().signal,
          postProgress: () => undefined,
        });
      },
      dispose() {},
    };

    try {
      await runFinalOcrIntegrationJob({
        id: 'page-recognition-policy',
        documentFingerprint: 'doc-policy',
        engineId: 'mock',
        requestedProfileId: 'clean-scan',
        mode,
        capabilities: { workerSupported: true, ocrWorkerSupported: true },
        explicitPages: createPlaceholderOcrPageInputs([0]),
        requestedPageIndexes: [0],
        totalPages: 1,
        policy: createOcrExecutionPolicy({
          domainLexicon: 'engineering',
          multiPass: false,
          preserveInterwordSpaces: false,
          languageHints: ['deu'],
        }),
        workerClient,
      });

      expect(recognize).toHaveBeenCalledOnce();
      expect(recognize.mock.calls[0][0].profile).toMatchObject({
        domainLexicon: 'engineering',
        multiPass: false,
        preserveInterwordSpaces: false,
        languageHints: ['deu'],
      });
    } finally {
      recognize.mockRestore();
    }
  });

  it('merges independent subset runs without changing the profiles recorded for untouched pages', async () => {
    const input = {
      id: 'subset-reread',
      documentFingerprint: 'doc-reread',
      revisionId: 'revision-1',
      engineId: 'mock',
      mode: 'main',
      scope: 'selected',
      totalPages: 3,
      explicitPages: createPlaceholderOcrPageInputs([0, 1, 2]),
      policy: createOcrExecutionPolicy(),
    } as const;
    const initial = await runFinalOcrIntegrationJob({
      ...input, requestedProfileId: 'clean-scan', requestedPageIndexes: [0, 1],
    });
    const prepared = prepareOcrSubsetReread({
      result: initial.result,
      documentFingerprint: input.documentFingerprint,
      revisionId: input.revisionId,
      engineId: input.engineId,
      totalPages: input.totalPages,
      pageIndexes: [1, 2],
      pageIdsByIndex: [],
    });
    expect(prepared?.pages.map(({ pageIndex }) => pageIndex)).toEqual([0]);

    const reread = await runFinalOcrIntegrationJob({
      ...input, requestedProfileId: 'table-heavy', requestedPageIndexes: [1, 2], existingResult: prepared,
    });
    expect(reread.result.pages).toHaveLength(3);
    const newerRevision = await runFinalOcrIntegrationJob({
      ...input, revisionId: 'revision-2', requestedProfileId: 'table-heavy',
      requestedPageIndexes: [2], existingResult: reread.result,
    });
    expect(newerRevision.result.pages.map(({ pageIndex }) => pageIndex)).toEqual([2]);
    expect(newerRevision.result.coverage?.requestedPageIndexes).toEqual([2]);
    expect(reread.result.pages[0]).toEqual(initial.result.pages[0]);
    expect(reread.result.coverage?.requestedPageIndexes).toEqual([0, 1, 2]);
    expect(reread.result.coverage?.counts).toMatchObject({ requested: 3, completed: 3, pending: 0 });
    expect(reread.result.diagnostics.filter(({ message }) => message.startsWith('Requested OCR profile')))
      .toEqual([
        expect.objectContaining({ pageIndex: 0, message: 'Requested OCR profile for page 1: clean-scan.' }),
        expect.objectContaining({ pageIndex: 1, message: 'Requested OCR profile for page 2: table-heavy.' }),
        expect.objectContaining({ pageIndex: 2, message: 'Requested OCR profile for page 3: table-heavy.' }),
      ]);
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
    expect(result.telemetry.batchesMeasured.map(({ pageIndexes, timeoutMs }) => [pageIndexes, timeoutMs]))
      .toEqual([[[0, 1], 108_000], [[2], 90_000]]);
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

  it.each(['rasterization', 'recognition'] as const)('enforces the same deadline during %s and ignores late completions', async (stage) => {
    vi.useFakeTimers();
    try {
      let markSlowStageStarted!: () => void;
      const slowStageStarted = new Promise<void>((resolve) => { markSlowStageStarted = resolve; });
      const pause = async () => {
        markSlowStageStarted();
        await new Promise((resolve) => setTimeout(resolve, 200));
      };
      const published = vi.fn();
      const rasterWorkerClient = {
        async rasterizePages(payload) {
          if (stage === 'rasterization' && payload.pageIndexes.length === 2) await pause();
          return payload.pageIndexes.map((pageIndex) => ({
            pageIndex, imageBytes: new Uint8Array(64), width: 4, height: 4, imageCount: 1,
          }));
        },
        dispose: vi.fn(),
      } satisfies Pick<OcrRasterWorkerClient, 'rasterizePages' | 'dispose'>;
      const baseWorker = makeWorkerClient();
      const workerClient = {
        async recognizePages(payload, options) {
          if (stage === 'recognition' && payload.pages.length === 2) {
            expect(options?.requestTimeoutMs).toBe(15_030);
            await pause();
          }
          const result = await baseWorker.recognizePages(payload, options);
          return { ...result, pages: payload.pages.map(({ pageIndex }) => makeUsablePage(pageIndex, 'Recognized text')) };
        },
        dispose: vi.fn(),
      } satisfies Pick<OcrWorkerClient, 'recognizePages' | 'dispose'>;
      let settled = false;
      const run = runFinalOcrIntegrationJob({
        id: 'deadline-test', documentFingerprint: 'deadline-doc', engineId: 'mock',
        requestedProfileId: 'clean-scan', mode: 'worker-raster-worker-ocr',
        capabilities: { workerSupported: true, rasterWorkerSupported: true, ocrWorkerSupported: true },
        pdfBytes: new Uint8Array([1, 2, 3]), requestedPageIndexes: [0, 1, 2], totalPages: 3, batchSize: 2,
        policy: { ...createOcrExecutionPolicy(), timeoutMs: 20, timeoutPerAdditionalPageMs: 10 },
        rasterWorkerClient, workerClient, onIncrementalResult: published,
      }).then((result) => { settled = true; return result; });

      await slowStageStarted;
      await vi.advanceTimersByTimeAsync(29);
      expect(settled).toBe(false);
      expect(published).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      const result = await run;
      expect(result.telemetry.batchesMeasured.map(({ timeoutMs }) => timeoutMs)).toEqual([30, 20]);
      expect(result.telemetry.batchesMeasured.every(({ cleanedBeforeNextBatch }) => cleanedBeforeNextBatch)).toBe(true);
      expect(result.telemetry.currentLiveRasterBytes).toBe(0);
      expect(result.result.coverage?.counts).toMatchObject({ timedOut: 2, usable: 1 });
      expect(result.result.pages.map(({ pageIndex }) => pageIndex)).toEqual([2]);
      const publications = published.mock.calls.length;
      await vi.advanceTimersByTimeAsync(200);
      expect(published).toHaveBeenCalledTimes(publications);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves a page completed inside a timed-out batch and retries only the unfinished page', async () => {
    vi.useFakeTimers();
    try {
      const firstPage = makeUsablePage(0, 'Completed before the deadline');
      const retriedPage = makeUsablePage(1, 'Recognized on retry');
      let markProgressReported!: () => void;
      const progressReported = new Promise<void>((resolve) => { markProgressReported = resolve; });
      const pagesSeen: number[][] = [];
      const workerClient = {
        async recognizePages(payload, options) {
          const pageIndexes = payload.pages.map(({ pageIndex }) => pageIndex);
          pagesSeen.push(pageIndexes);
          if (pageIndexes.length === 2) {
            const progress = {
              status: 'page-completed', completedPages: 1, totalPages: 2, completedPage: firstPage,
            } as const;
            options?.onProgress?.(progress);
            markProgressReported();
            await new Promise((resolve) => setTimeout(resolve, 100));
            const lateProgress = { ...progress, completedPages: 2, completedPage: retriedPage };
            options?.onProgress?.(lateProgress);
          }
          return {
            ...makeResult(payload.documentFingerprint, pageIndexes),
            pages: pageIndexes.map((index) => index === 0 ? firstPage : retriedPage),
          };
        },
        dispose: vi.fn(),
      } satisfies Pick<OcrWorkerClient, 'recognizePages' | 'dispose'>;
      const onIncrementalResult = vi.fn();
      const onProgress = vi.fn();
      const input = {
        id: 'partly-completed-batch', documentFingerprint: 'partial-deadline-doc', engineId: 'mock',
        requestedProfileId: 'clean-scan', mode: 'worker-ocr',
        capabilities: { workerSupported: true, ocrWorkerSupported: true },
        explicitPages: createPlaceholderOcrPageInputs([0, 1]), totalPages: 2, batchSize: 2,
        pageIdsByIndex: ['first', 'second'], requestedPageIndexes: [0, 1],
        policy: { ...createOcrExecutionPolicy(), timeoutMs: 30, timeoutPerAdditionalPageMs: 0 },
        workerClient, onIncrementalResult, onProgress,
      } satisfies Parameters<typeof runFinalOcrIntegrationJob>[0];
      const run = runFinalOcrIntegrationJob(input);
      await progressReported;
      await vi.advanceTimersByTimeAsync(30);
      const { result } = await run;
      expect(result.pages).toEqual([{ ...firstPage, pageId: 'first' }]);
      expect(result.coverage?.outcomes.map(({ pageId, status }) => [pageId, status]))
        .toEqual([['first', 'completed'], ['second', 'timed-out']]);

      const publications = onIncrementalResult.mock.calls.length;
      const progressUpdates = onProgress.mock.calls.length;
      await vi.advanceTimersByTimeAsync(100);
      expect(onIncrementalResult).toHaveBeenCalledTimes(publications);
      expect(onProgress).toHaveBeenCalledTimes(progressUpdates);

      const retry = await runFinalOcrIntegrationJob({
        ...input,
        existingResult: result,
        requestedPageIndexes: result.coverage?.outcomes
          .filter(({ usableOutput }) => !usableOutput).map(({ pageIndex }) => pageIndex) ?? [],
      });
      expect(pagesSeen).toEqual([[0, 1], [1]]);
      expect(retry.result.pages).toEqual([{ ...firstPage, pageId: 'first' }, { ...retriedPage, pageId: 'second' }]);
      expect(retry.result.coverage?.counts).toMatchObject({ usable: 2, incomplete: 0 });
    } finally {
      vi.useRealTimers();
    }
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
        timeoutPerAdditionalPageMs: 0,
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
