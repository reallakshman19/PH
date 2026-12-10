import {sameOcrProgressEvidence} from './ocrProgressEvidence';
import type { PageId } from '../pages/types';
import type { OcrEnginePageInput } from './engines/ocrEngineContract';
import type { OcrProfileId } from './ocrProfiles';
import { planOcrPage } from './ocrAreaProcessing';
import {
  applyOutcomesToOcrDocumentCoverage,
  classifyOcrPageCoverageOutcome,
  createInitialOcrDocumentCoverage,
  isKnownBlankOcrPage,
  mergeOcrPageResultsByIdentity,
} from './ocrCoverage';
import type {
  OcrDiagnostic,
  OcrDocumentCoverage,
  OcrDocumentResult,
  OcrPageCoverageEntry,
  OcrPageResult,
  OcrRunScope,
} from './types';
import {
  createOcrExecutionPlan,
  OcrBatchTimeoutError,
  resolveOcrBatchTimeoutMs,
  type OcrExecutionPolicy,
} from './ocrExecutionPolicy';
import {
  createOcrPipelineBatchPlan,
  resolvePipelinePageInputsForBatchPlan,
  type OcrPipelineBatchPlan,
  type OcrPipelineBatchTaskInput,
} from './ocrPipelineBatchPlanner';
import {
  runOcrPipelineRecognition,
  type OcrPipelineCapabilities,
  type OcrPipelineMode,
} from './ocrPipelineMode';
import {
  OcrBatchSchedulerCancelledError,
  runOcrBatchScheduler,
  type OcrBatchSchedulerSnapshot,
  type OcrBatchTask,
} from './ocrBatchScheduler';
import type { OcrWorkerClient } from './workers/ocrWorkerClient';
import type { OcrRasterWorkerClient } from './workers/ocrRasterWorkerClient';
import type { OcrJobRunnerSnapshot } from './ocrJobRunner';
import { recoverOcrAnswerGrid } from './tables/ocrAnswerGridRecovery';
import { inspectOcrRuledTable } from './tables/ocrRuledTableClient';

export interface OcrBatchBoundaryMeasurement {
  batchIndex: number;
  pageIndexes: number[];
  timeoutMs: number;
  liveRasterPages: number;
  liveRasterBytes: number;
  cleanedBeforeNextBatch: boolean;
}

export interface OcrRasterBoundaryTelemetry {
  peakSimultaneousRasterPages: number;
  peakSimultaneousRasterBytes: number;
  currentLiveRasterPages: number;
  currentLiveRasterBytes: number;
  batchesMeasured: OcrBatchBoundaryMeasurement[];
}

export interface RunFinalOcrIntegrationJobInput {
  id: string;
  documentFingerprint: string;
  revisionId?: string | null;
  engineId: string;
  requestedProfileId: OcrProfileId;
  forceOcr?: boolean;
  scope?: OcrRunScope;
  pageIdsByIndex?:
    | ReadonlyMap<number, PageId>
    | ReadonlyArray<PageId | null | undefined>;
  existingResult?: OcrDocumentResult | null;

  mode: OcrPipelineMode;
  capabilities?: Partial<OcrPipelineCapabilities>;

  pdfBytes?: Uint8Array | null;
  explicitPages?: OcrEnginePageInput[];

  requestedPageIndexes: number[];
  totalPages: number;

  policy: OcrExecutionPolicy;
  batchSize?: number;
  batchConcurrency?: number;

  workerClient?: Pick<OcrWorkerClient, 'recognizePages' | 'dispose'>;
  rasterWorkerClient?: Pick<OcrRasterWorkerClient, 'rasterizePages' | 'dispose'>;

  signal?: AbortSignal;

  onProgress?: (snapshot: OcrJobRunnerSnapshot) => void;
  onIncrementalResult?: (result: OcrDocumentResult) => void;
  onBatchSnapshot?: (snapshot: OcrBatchSchedulerSnapshot<OcrPipelineBatchTaskInput>) => void;
  onBatchCheckpoint?: (
    task: OcrBatchTask<OcrPipelineBatchTaskInput>,
    output: OcrDocumentResult,
    batchIndex: number,
  ) => Promise<void> | void;
  recycleAfterBatch?: boolean;
  onRecycleWorker?: (batchIndex: number) => Promise<void> | void;
  onDiagnostic?: (diagnostic: OcrFinalIntegrationDiagnostic) => void;
}

export interface RunFinalOcrIntegrationJobResult {
  id: string;
  documentFingerprint: string;
  mode: OcrPipelineMode;
  batchPlan: OcrPipelineBatchPlan;
  result: OcrDocumentResult;
  diagnostics: OcrFinalIntegrationDiagnostic[];
  batchSnapshot: OcrBatchSchedulerSnapshot<OcrPipelineBatchTaskInput>;
  telemetry: OcrRasterBoundaryTelemetry;
  cancelled: boolean;
}

export interface OcrFinalIntegrationDiagnostic {
  level: 'info' | 'warning' | 'error';
  code:
    | 'OCR_FINAL_EXECUTION_PLAN_READY'
    | 'OCR_FINAL_EXECUTION_PLAN_FAILED'
    | 'OCR_FINAL_BATCH_PLAN_READY'
    | 'OCR_FINAL_BATCH_RUN_STARTED'
    | 'OCR_FINAL_BATCH_TIMEOUT_BUDGET'
    | 'OCR_FINAL_BATCH_RUN_COMPLETED'
    | 'OCR_FINAL_RESULT_MERGED'
    | 'OCR_FINAL_NO_RESULTS'
    | 'OCR_FINAL_CANCELLED';
  message: string;
}

function raceWithBatchAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  createAbortError: () => Error,
): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(createAbortError());
  }

  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      promise.catch(() => undefined);
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

export async function runFinalOcrIntegrationJob(
  input: RunFinalOcrIntegrationJobInput,
): Promise<RunFinalOcrIntegrationJobResult> {
  const diagnostics: OcrFinalIntegrationDiagnostic[] = [];
  const telemetry: OcrRasterBoundaryTelemetry = {
    peakSimultaneousRasterPages: 0,
    peakSimultaneousRasterBytes: 0,
    currentLiveRasterPages: 0,
    currentLiveRasterBytes: 0,
    batchesMeasured: [],
  };

  const emitDiagnostic = (diagnostic: OcrFinalIntegrationDiagnostic) => {
    diagnostics.push(diagnostic);
    input.onDiagnostic?.(diagnostic);
  };

  const executionPlan = createOcrExecutionPlan({
    requestedPageIndexes: input.requestedPageIndexes,
    totalPages: input.totalPages,
    policy: input.policy,
  });

  if (executionPlan.diagnostics.some((item) => item.level === 'error')) {
    const message =
      executionPlan.diagnostics.find((item) => item.level === 'error')?.message
      ?? 'OCR execution plan failed.';

    emitDiagnostic({
      level: 'error',
      code: 'OCR_FINAL_EXECUTION_PLAN_FAILED',
      message,
    });

    throw new Error(message);
  }

  emitDiagnostic({
    level: 'info',
    code: 'OCR_FINAL_EXECUTION_PLAN_READY',
    message: `${executionPlan.allowedPageIndexes.length} page(s) accepted by OCR execution policy.`,
  });

  const batchSize =
    input.batchSize
    ?? input.policy.batchChunkSize
    ?? (input.policy.preset === 'ten-page-batch' ? 10 : 5);

  const processingPlan = planOcrPage(input.policy);
  const batchPlan = await createOcrPipelineBatchPlan({
    mode: input.mode,
    capabilities: input.capabilities,
    pdfBytes: input.pdfBytes,
    explicitPages: input.explicitPages,
    pageIndexes: executionPlan.allowedPageIndexes,
    batchSize,
    rasterScale: processingPlan.raster.scale,
    maxCanvasPixels: processingPlan.raster.maxCanvasPixels,
    preprocessing: processingPlan.raster.preprocessing,
  });

  if (batchPlan.batchTasks.length === 0) {
    emitDiagnostic({
      level: 'error',
      code: 'OCR_FINAL_NO_RESULTS',
      message: 'OCR final integration job has no batch tasks to run.',
    });

    throw new Error('OCR final integration job has no batch tasks to run.');
  }

  emitDiagnostic({
    level: 'info',
    code: 'OCR_FINAL_BATCH_PLAN_READY',
    message: `${batchPlan.batchTasks.length} OCR batch task(s) prepared using ${batchPlan.rasterPlanKind}.`,
  });

  const requestedPageIds = executionPlan.allowedPageIndexes.map((idx) =>
    resolvePageIdForIndex(input.pageIdsByIndex, idx),
  );

  const prior = input.existingResult;
  const existingResult = prior?.coverage?.verified
    && prior.documentFingerprint === input.documentFingerprint
    && prior.coverage.documentFingerprint === input.documentFingerprint
    && (prior.coverage.revisionId ?? null) === (input.revisionId ?? null)
    && prior.engineId === input.engineId
    ? prior : null;
  let coverage: OcrDocumentCoverage = existingResult?.coverage
      ? { ...existingResult.coverage, terminalState: 'running' }
      : createInitialOcrDocumentCoverage({
          documentFingerprint: input.documentFingerprint,
          revisionId: input.revisionId ?? null,
          scope: input.scope ?? 'all',
          requestedPageIndexes: executionPlan.allowedPageIndexes,
          requestedPageIds,
        });

  let cumulativePages = [...(existingResult?.pages ?? [])];
  const cumulativeDiagnostics: OcrDiagnostic[] = [
    ...(existingResult?.diagnostics ?? []),
    ...executionPlan.allowedPageIndexes.map((pageIndex) => ({
      level: 'info',
      code: 'OCR_FINAL_EXECUTION_PLAN_READY',
      pageIndex,
      message: 'Requested OCR profile for page ' + (pageIndex + 1) + ': ' + input.requestedProfileId + '.',
    } satisfies OcrDiagnostic)),
    ...mapFinalDiagnosticsToOcrDiagnostics(diagnostics),
    ...batchPlan.resolvedMode.diagnostics.map((diagnostic) => ({
      level: diagnostic.level,
      code: diagnostic.code,
      message: diagnostic.message,
    } satisfies OcrDiagnostic)),
    ...batchPlan.diagnostics.map((diagnostic) => ({
      level: diagnostic.level,
      code: diagnostic.code,
      message: diagnostic.message,
    } satisfies OcrDiagnostic)),
  ];

  // If already aborted before batch execution starts, perform zero raster/recognition work.
  if (input.signal?.aborted) {
    emitDiagnostic({
      level: 'warning',
      code: 'OCR_FINAL_CANCELLED',
      message: 'OCR final integration job was cancelled before execution.',
    });
    const finalCoverage = applyOutcomesToOcrDocumentCoverage(coverage, [], {
      terminal: true,
      runCancelled: true,
    });
    const cancelledResult = buildMergedDocument({
      documentFingerprint: input.documentFingerprint,
      engineId: input.engineId,
      profileId: input.requestedProfileId,
      pages: cumulativePages,
      diagnostics: [
        ...cumulativeDiagnostics,
        ...mapFinalDiagnosticsToOcrDiagnostics(diagnostics),
      ],
      coverage: finalCoverage,
    });
    const cancelledSnapshot = await runOcrBatchScheduler<OcrPipelineBatchTaskInput, OcrDocumentResult>({
      tasks: batchPlan.batchTasks,
      concurrency: 1,
      signal: input.signal,
      runTask: async () => cancelledResult,
      onSnapshot: input.onBatchSnapshot,
    });
    return {
      id: input.id,
      documentFingerprint: input.documentFingerprint,
      mode: batchPlan.resolvedMode.effectiveMode,
      batchPlan,
      result: cancelledResult,
      diagnostics,
      batchSnapshot: cancelledSnapshot.snapshot,
      telemetry,
      cancelled: true,
    };
  }

  emitDiagnostic({
    level: 'info',
    code: 'OCR_FINAL_BATCH_RUN_STARTED',
    message: 'OCR batch execution started.',
  });

  const ownsWorkerClient = !input.workerClient;
  const ownsRasterClient = !input.rasterWorkerClient;

  const batchRun = await runOcrBatchScheduler<OcrPipelineBatchTaskInput, OcrDocumentResult>({
    tasks: batchPlan.batchTasks,
    concurrency: 1,
    signal: input.signal,
    retainResults:false,
    recycleAfterBatch: input.recycleAfterBatch ?? Boolean(input.onRecycleWorker),
    onBatchCheckpoint: async (task, batchResult, batchIndex) => {
      if (input.onBatchCheckpoint) {
        await input.onBatchCheckpoint(task, stripRasterReferencesFromDoc(batchResult), batchIndex);
      }
    },
    onRecycleWorker: input.onRecycleWorker,
    runTask: async (task, schedulerSignal) => {
      const timeoutMs = resolveOcrBatchTimeoutMs(input.policy, task.pageIndexes.length);
      const deadline = Date.now() + timeoutMs;
      const workerTimeoutMs = Math.max(timeoutMs + 15_000, timeoutMs * 2);
      emitDiagnostic({
        level: 'info',
        code: 'OCR_FINAL_BATCH_TIMEOUT_BUDGET',
        message: `OCR batch ${task.index + 1} allows ${timeoutMs / 1000} seconds for ${task.pageIndexes.length} page(s).`,
      });
      const batchAbort = new AbortController();
      let timedOut = false;

      const onSchedulerAbort = () => {
        batchAbort.abort();
      };

      if (schedulerSignal.aborted) {
        batchAbort.abort();
        throw new OcrBatchSchedulerCancelledError();
      }
      schedulerSignal.addEventListener('abort', onSchedulerAbort, { once: true });

      const timeoutId = setTimeout(() => {
        timedOut = true;
        batchAbort.abort();
      }, timeoutMs);

      let pageInputs: OcrEnginePageInput[] = [];
      let blankPageIndexes = new Set<number>();
      const batchPageIndexes = new Set(task.pageIndexes);
      const reportedPages = new Map<number, OcrPageResult>();
      const lastReportedSource=new Map<number,OcrPageResult>();
      let liveMergedPages:OcrPageResult[]|undefined;
      let previousLiveEvidence:OcrDocumentResult|undefined;
      const measurement: OcrBatchBoundaryMeasurement = {
        batchIndex: task.index,
        pageIndexes: [...task.pageIndexes],
        timeoutMs,
        liveRasterPages: 0,
        liveRasterBytes: 0,
        cleanedBeforeNextBatch: false,
      };

      const createStopError = () =>
        schedulerSignal.aborted || input.signal?.aborted
          ? new OcrBatchSchedulerCancelledError()
          : new OcrBatchTimeoutError(timeoutMs, task.pageIndexes);

      const throwIfBatchStopped = () => {
        if (schedulerSignal.aborted || input.signal?.aborted) {
          throw new OcrBatchSchedulerCancelledError();
        }
        if (timedOut || batchAbort.signal.aborted) {
          throw new OcrBatchTimeoutError(timeoutMs, task.pageIndexes);
        }
      };

      try {
        // Step 1: Rasterize ONLY this batch's page indexes (never pre-rasterize all batches)
        const resolvedInputs = await raceWithBatchAbort(
          resolvePipelinePageInputsForBatchPlan({
            mode: batchPlan.resolvedMode.effectiveMode,
            effectiveMode: batchPlan.resolvedMode.effectiveMode,
            capabilities: input.capabilities,
            pdfBytes: input.pdfBytes,
            explicitPages: input.explicitPages,
            pageIndexes: task.pageIndexes,
            batchSize,
            rasterScale: processingPlan.raster.scale,
            maxCanvasPixels: processingPlan.raster.maxCanvasPixels,
            preprocessing: processingPlan.raster.preprocessing,
            forceOcr: Boolean(input.forceOcr || input.requestedProfileId === 'force-ocr'),
            rasterWorkerClient: input.rasterWorkerClient,
            disposeWorkerClientAfterRun: ownsRasterClient,
            workerTimeoutMs,
            signal: batchAbort.signal,
            onRasterProgress: (progress) => {
              if (!batchAbort.signal.aborted) {
                emitDiagnostic({
                  level: 'info',
                  code: 'OCR_FINAL_BATCH_PLAN_READY',
                  message: progress.message ?? `Rasterized ${progress.completedPages}/${progress.totalPages} page(s).`,
                });
              }
            },
          }),
          batchAbort.signal,
          createStopError,
        );

        pageInputs = resolvedInputs.pageInputs;
        throwIfBatchStopped();
        blankPageIndexes = new Set(
          pageInputs.filter((p) => p.isBlank).map((p) => p.pageIndex),
        );

        // Instrument simultaneous live raster pages & bytes at raster/recognition boundary
        const liveBytes = pageInputs.reduce(
          (sum, p) => sum + (p.imageBytes?.byteLength ?? 0),
          0,
        );
        const liveRasterPages = pageInputs.filter((page) => (page.imageBytes?.byteLength ?? 0) > 0).length;
        measurement.liveRasterPages = liveRasterPages;
        measurement.liveRasterBytes = liveBytes;
        telemetry.currentLiveRasterPages = liveRasterPages;
        telemetry.currentLiveRasterBytes = liveBytes;
        telemetry.peakSimultaneousRasterPages = Math.max(
          telemetry.peakSimultaneousRasterPages,
          liveRasterPages,
        );
        telemetry.peakSimultaneousRasterBytes = Math.max(
          telemetry.peakSimultaneousRasterBytes,
          liveBytes,
        );

        // Step 2: Recognize this batch (disposing ONLY task-owned worker clients)
        const batchDocResult = await raceWithBatchAbort(
          runOcrPipelineRecognition({
            id: task.id,
            documentFingerprint: input.documentFingerprint,
            engineId: input.engineId,
            requestedProfileId: input.requestedProfileId,
            recognition: processingPlan.recognition,
            forceOcr: input.forceOcr,
            mode: batchPlan.resolvedMode.effectiveMode,
            explicitPages: pageInputs,
            pageIndexes: task.pageIndexes,
            rasterScale: processingPlan.raster.scale,
            maxCanvasPixels: processingPlan.raster.maxCanvasPixels,
            preprocessing: processingPlan.raster.preprocessing,
            workerClient: input.workerClient,
            disposeWorkerClientAfterRun: ownsWorkerClient,
            workerTimeoutMs,
            signal: batchAbort.signal,
            pageInputs,
            onProgress: (snapshot) => {
              if (schedulerSignal.aborted || input.signal?.aborted || batchAbort.signal.aborted) {
                return;
              }
              const settledBeforeBatch =
                coverage.counts.completed + coverage.counts.blank;
              // Worker progress often repeats the same completed-page objects
              // during recognition. Avoid re-normalizing and sorting the entire
              // settled document when only the progress counters change.
              let changed=false;
              for(const raw of snapshot.partialResult.pages){
                const pageIndex=raw.pageIndex??raw.pageNumber-1;
                if(!batchPageIndexes.has(pageIndex)||lastReportedSource.get(pageIndex)===raw)continue;
                lastReportedSource.set(pageIndex,raw);
                reportedPages.set(pageIndex,attachPageIdsToPages([raw],input.pageIdsByIndex)[0]);changed=true;
              }
              if(changed||!liveMergedPages)liveMergedPages=mergeOcrPageResultsByIdentity({
                existingPages:cumulativePages,incomingPages:[...reportedPages.values()],
              });
              const totalRequested = coverage.counts.requested || executionPlan.allowedPageIndexes.length;
              const currentCompleted = Math.min(
                totalRequested,
                settledBeforeBatch + (snapshot.job.progress?.completedPages ?? 0),
              );
              const liveEvidence:OcrDocumentResult={
                ...snapshot.partialResult,pages:liveMergedPages,
                diagnostics:[...cumulativeDiagnostics,...snapshot.partialResult.diagnostics],coverage,
              };
              const progressOnly=snapshot.job.status==='running'&&sameOcrProgressEvidence(previousLiveEvidence,liveEvidence);
              previousLiveEvidence=liveEvidence;
              input.onProgress?.({
                ...snapshot,
                progressOnly,
                job: {
                  ...snapshot.job,
                  id: input.id,
                  pageIndexes: [...executionPlan.allowedPageIndexes],
                  progress: {
                    totalPages: totalRequested,
                    completedPages: currentCompleted,
                    failedPages: coverage.counts.failed + coverage.counts.timedOut,
                    currentPageIndex: snapshot.job.progress?.currentPageIndex,
                    stage: snapshot.job.progress?.stage ?? 'recognizing',
                    batchIndex: task.index,
                    totalBatches: batchPlan.batchTasks.length,
                  },
                },
                partialResult:liveEvidence,
              });
            },
          }),
          batchAbort.signal,
          createStopError,
        );

        throwIfBatchStopped();

        const anchoredBatchPages = attachPageIdsToPages(batchDocResult.pages, input.pageIdsByIndex);
        for (const page of anchoredBatchPages) {
          const pageIndex = page.pageIndex ?? page.pageNumber - 1;
          if (batchPageIndexes.has(pageIndex)) reportedPages.set(pageIndex, page);
        }
        if (input.engineId === 'tesseract-js') {
          const rasters = new Map(pageInputs.map((page) => [page.pageIndex, page]));
          for (const [index, page] of anchoredBatchPages.entries()) {
            if (deadline - Date.now() <= 2_000) break;
            const pageIndex = page.pageIndex ?? page.pageNumber - 1;
            const reviewed = await inspectOcrRuledTable(page, rasters.get(pageIndex), batchAbort.signal);
            anchoredBatchPages[index] = reviewed;
            if (batchPageIndexes.has(pageIndex)) reportedPages.set(pageIndex, reviewed);
          }
          throwIfBatchStopped();
        }

        // Release batch raster buffers cleanly BEFORE merging/checkpointing/advancing
        releasePageInputRasters(pageInputs);
        telemetry.currentLiveRasterPages = 0;
        telemetry.currentLiveRasterBytes = 0;
        measurement.cleanedBeforeNextBatch = true;
        telemetry.batchesMeasured.push(measurement);

        // Step 3: Result merge & coverage update
        if (input.pdfBytes && input.engineId === 'tesseract-js') {
          for (const [index, page] of anchoredBatchPages.entries()) {
            const recovered = await recoverOcrAnswerGrid({
              page,
              pdfBytes: input.pdfBytes,
              maxCanvasPixels: input.policy.maxCanvasPixels,
              budgetMs: Math.min(18_000, deadline - Date.now() - 1_000),
              signal: batchAbort.signal,
            });
            anchoredBatchPages[index] = recovered;
            const pageIndex = recovered.pageIndex ?? recovered.pageNumber - 1;
            if (batchPageIndexes.has(pageIndex)) reportedPages.set(pageIndex, recovered);
          }
          throwIfBatchStopped();
        }
        const batchOutcomeEntries: OcrPageCoverageEntry[] = task.pageIndexes.map((pageIndex) => {
          const page = anchoredBatchPages.find(
            (p) => (p.pageIndex ?? (p.pageNumber - 1)) === pageIndex,
          );
          const pageId = page?.pageId ?? resolvePageIdForIndex(input.pageIdsByIndex, pageIndex);
          const prevAttempts = coverage.outcomes.find((o) => o.pageIndex === pageIndex)?.attempts;
          return classifyOcrPageCoverageOutcome({
            pageIndex,
            pageId,
            page,
            knownBlank: blankPageIndexes.has(pageIndex) || isKnownBlankOcrPage(page),
            previousAttempts: prevAttempts,
          });
        });

        cumulativePages = mergeOcrPageResultsByIdentity({
          existingPages: cumulativePages,
          incomingPages: anchoredBatchPages,
        });
        cumulativeDiagnostics.push(...batchDocResult.diagnostics);
        coverage = applyOutcomesToOcrDocumentCoverage(coverage, batchOutcomeEntries, {
          terminal: false,
        });

        const cleanBatchDoc: OcrDocumentResult = {
          ...batchDocResult,
          pages: anchoredBatchPages,
        };
        const incrementalMergedDoc = buildMergedDocument({
          documentFingerprint: input.documentFingerprint,
          engineId: input.engineId,
          profileId: input.requestedProfileId,
          pages: cumulativePages,
          diagnostics: cumulativeDiagnostics,
          coverage,
        });

        if (!schedulerSignal.aborted && !input.signal?.aborted) {
          input.onIncrementalResult?.(incrementalMergedDoc);
          input.onProgress?.({
            job: {
              id: input.id,
              documentFingerprint: input.documentFingerprint,
              documentKey: input.documentFingerprint,
              engineId: input.engineId,
              profileId: input.requestedProfileId,
              pageIndexes: [...executionPlan.allowedPageIndexes],
              pageNumbers: executionPlan.allowedPageIndexes.map((i) => i + 1),
              results: cumulativePages,
              queuedAt: Date.now(),
              cancelled: false,
              status: 'running',
              progress: {
                totalPages: coverage.counts.requested,
                completedPages: coverage.counts.completed + coverage.counts.blank,
                failedPages: coverage.counts.failed + coverage.counts.timedOut,
                batchIndex: task.index,
                totalBatches: batchPlan.batchTasks.length,
                stage: 'finalizing',
              },
            },
            partialResult: incrementalMergedDoc,
            preflight: {
              documentFingerprint: input.documentFingerprint,
              pageDecisions: [],
              queuedPageIndexes: [...executionPlan.allowedPageIndexes],
              skippedPageIndexes: [],
              diagnostics: [],
            },
            message: `Completed batch ${task.index + 1}/${batchPlan.batchTasks.length}.`,
          });
        }

        return cleanBatchDoc;
      } catch (error) {
        batchAbort.abort();
        releasePageInputRasters(pageInputs);
        telemetry.currentLiveRasterPages = 0;
        telemetry.currentLiveRasterBytes = 0;
        measurement.cleanedBeforeNextBatch = true;
        telemetry.batchesMeasured.push(measurement);

        const cancelled = Boolean(schedulerSignal.aborted || input.signal?.aborted);
        let batchError = error;
        if (cancelled) batchError = new OcrBatchSchedulerCancelledError();
        else if (timedOut) batchError = new OcrBatchTimeoutError(timeoutMs, task.pageIndexes);
        const errorMessage = batchError instanceof Error ? batchError.message : 'OCR batch failed.';

        const outcomes = task.pageIndexes.map((pageIndex) => {
          const page = reportedPages.get(pageIndex);
          return classifyOcrPageCoverageOutcome({
            pageIndex,
            pageId: resolvePageIdForIndex(input.pageIdsByIndex, pageIndex),
            previousAttempts: coverage.outcomes.find((o) => o.pageIndex === pageIndex)?.attempts,
            ...(page
              ? { page, knownBlank: blankPageIndexes.has(pageIndex) }
              : { cancelled, timedOut, failedMessage: cancelled ? undefined : errorMessage }),
          });
        });
        cumulativePages = mergeOcrPageResultsByIdentity({
          existingPages: cumulativePages,
          incomingPages: [...reportedPages.values()],
        });
        coverage = applyOutcomesToOcrDocumentCoverage(coverage, outcomes, { terminal: false });
        if (cancelled) throw batchError;

        cumulativeDiagnostics.push({
          level: 'error',
          code: timedOut ? 'OCR_BATCH_TIMED_OUT' : 'OCR_ENGINE_FAILED',
          message: errorMessage,
          pageIndex: task.pageIndexes[0],
        });
        input.onIncrementalResult?.(
          buildMergedDocument({
            documentFingerprint: input.documentFingerprint,
            engineId: input.engineId,
            profileId: input.requestedProfileId,
            pages: cumulativePages,
            diagnostics: cumulativeDiagnostics,
            coverage,
          }),
        );
        throw batchError;
      } finally {
        clearTimeout(timeoutId);
        schedulerSignal.removeEventListener('abort', onSchedulerAbort);
      }
    },
    onSnapshot: (snapshot) => {
      if (!input.signal?.aborted) {
        input.onBatchSnapshot?.(snapshot);
      }
    },
  });

  const cancelled = Boolean(input.signal?.aborted || batchRun.snapshot.status === 'cancelled');

  if (cancelled) {
    emitDiagnostic({
      level: 'warning',
      code: 'OCR_FINAL_CANCELLED',
      message: 'OCR final integration job was cancelled; keeping already-settled results.',
    });
  } else {
    emitDiagnostic({
      level: 'info',
      code: 'OCR_FINAL_BATCH_RUN_COMPLETED',
      message: `OCR batch execution finished with status ${batchRun.snapshot.status}.`,
    });
  }

  coverage = applyOutcomesToOcrDocumentCoverage(coverage, [], {
    terminal: true,
    runCancelled: cancelled,
  });

  emitDiagnostic({
    level: 'info',
    code: 'OCR_FINAL_RESULT_MERGED',
    message: `${cumulativePages.length} OCR page result(s) merged (${coverage.counts.completed + coverage.counts.blank}/${coverage.counts.requested} covered).`,
  });

  const merged = buildMergedDocument({
    documentFingerprint: input.documentFingerprint,
    engineId: input.engineId,
    profileId: input.requestedProfileId,
    pages: cumulativePages,
    diagnostics: [
      ...cumulativeDiagnostics,
      ...mapFinalDiagnosticsToOcrDiagnostics(diagnostics),
    ],
    coverage,
  });

  return {
    id: input.id,
    documentFingerprint: input.documentFingerprint,
    mode: batchPlan.resolvedMode.effectiveMode,
    batchPlan,
    result: merged,
    diagnostics,
    batchSnapshot: batchRun.snapshot,
    telemetry,
    cancelled,
  };
}

export function mergeOcrDocumentResults(input: {
  documentFingerprint: string;
  engineId: string;
  profileId: OcrProfileId;
  results: OcrDocumentResult[];
  diagnostics?: OcrDiagnostic[];
}): OcrDocumentResult {
  let pages: OcrPageResult[] = [];
  const diagnostics: OcrDiagnostic[] = [...(input.diagnostics ?? [])];

  for (const result of input.results) {
    pages = mergeOcrPageResultsByIdentity({
      existingPages: pages,
      incomingPages: result.pages,
    });
    diagnostics.push(...result.diagnostics);
  }

  return {
    documentFingerprint: input.documentFingerprint,
    createdAt: new Date().toISOString(),
    engineId: input.engineId,
    profileId: input.profileId,
    pages,
    diagnostics,
  };
}

export function mapFinalDiagnosticsToOcrDiagnostics(
  diagnostics: OcrFinalIntegrationDiagnostic[],
): OcrDiagnostic[] {
  return diagnostics.map((diagnostic) => ({
    level: diagnostic.level,
    code: diagnostic.code,
    message: diagnostic.message,
  }));
}

function resolvePageIdForIndex(
  pageIdsByIndex:
    | ReadonlyMap<number, PageId>
    | ReadonlyArray<PageId | null | undefined>
    | undefined,
  pageIndex: number,
): PageId | undefined {
  if (!pageIdsByIndex) {
    return undefined;
  }
  if (pageIdsByIndex instanceof Map) {
    return pageIdsByIndex.get(pageIndex);
  }
  if (Array.isArray(pageIdsByIndex)) {
    return pageIdsByIndex[pageIndex] ?? undefined;
  }
  return undefined;
}

function attachPageIdsToPages(
  pages: readonly OcrPageResult[],
  pageIdsByIndex?:
    | ReadonlyMap<number, PageId>
    | ReadonlyArray<PageId | null | undefined>,
): OcrPageResult[] {
  return pages.map((page) => {
    const pageIndex = page.pageIndex ?? (page.pageNumber - 1);
    const pageId = page.pageId ?? resolvePageIdForIndex(pageIdsByIndex, pageIndex);
    return {
      ...page,
      pageIndex,
      pageNumber: pageIndex + 1,
      ...(pageId ? { pageId } : {}),
    };
  });
}

function buildMergedDocument(input: {
  documentFingerprint: string;
  engineId: string;
  profileId: OcrProfileId;
  pages: readonly OcrPageResult[];
  diagnostics: readonly OcrDiagnostic[];
  coverage: OcrDocumentCoverage;
}): OcrDocumentResult {
  return {
    documentFingerprint: input.documentFingerprint,
    createdAt: new Date().toISOString(),
    engineId: input.engineId,
    profileId: input.profileId,
    pages: [...input.pages].sort(
      (a, b) => (a.pageIndex ?? (a.pageNumber - 1)) - (b.pageIndex ?? (b.pageNumber - 1)),
    ),
    diagnostics: [...input.diagnostics],
    coverage: input.coverage,
  };
}

function releasePageInputRasters(pageInputs: OcrEnginePageInput[]): void {
  for (const page of pageInputs) {
    page.imageBytes = new Uint8Array(0);
  }
  pageInputs.splice(0, pageInputs.length);
}

function stripRasterReferencesFromDoc(doc: OcrDocumentResult): OcrDocumentResult {
  return {
    ...doc,
    pages: [...doc.pages],
    diagnostics: [...doc.diagnostics],
  };
}
