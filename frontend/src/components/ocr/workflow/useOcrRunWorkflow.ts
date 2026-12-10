import React from 'react';
import type { OcrJobRunnerPageInput } from '@/core/ocr/ocrJobRunner';
import type { PageId } from '@/core/pages/types';
import { pageAtPhysicalIndex } from '@/core/pages/pageGraph';
import type { OcrProfileId } from '@/core/ocr/ocrProfiles';
import type { OcrDocumentResult, OcrRunScope } from '@/core/ocr/types';
import {
  applyOutcomesToOcrDocumentCoverage,
  prepareOcrSubsetReread,
  resolveEffectiveOcrCoverage,
  type EffectiveOcrCoverageSummary,
} from '@/core/ocr/ocrCoverage';
import { useShallow } from 'zustand/react/shallow';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { useSessionStore } from '@/core/session/store';
import { updateOcrProcessingPolicy, useOcrProcessingPolicy } from '@/core/ocr/ocrProcessingPreferences';
import {
  createOcrExecutionPlan,
  createOcrExecutionPolicy,
  type OcrExecutionPolicy,
} from '@/core/ocr/ocrExecutionPolicy';
import {
  createRetryTasksFromFailedBatches,
  type OcrBatchSchedulerSnapshot,
} from '@/core/ocr/ocrBatchScheduler';
import {
  runFinalOcrIntegrationJob,
  type OcrRasterBoundaryTelemetry,
} from '@/core/ocr/ocrFinalIntegration';
import type { OcrPipelineMode } from '@/core/ocr/ocrPipelineMode';

export type OcrRunWorkflowState = 'idle' | 'ready' | 'running' | 'complete' | 'error';

export interface FrozenOcrRunRequest {
  readonly documentFingerprint: string;
  readonly documentKey: string | null;
  readonly activeRevisionId: string | null;
  readonly scope: OcrRunScope;
  readonly requestedPageIndexes: number[];
  readonly pageIdsByIndex: ReadonlyArray<PageId | null>;
  readonly totalPages: number;
  readonly policy: OcrExecutionPolicy;
  readonly pipelineMode: OcrPipelineMode;
  readonly engineId: string;
  readonly profileId: OcrProfileId;
  readonly forceOcr: boolean;
  readonly pdfBytes: Uint8Array | null;
  readonly explicitPages?: OcrJobRunnerPageInput[];
}

interface ActiveOcrRunOwner {
  readonly generation: number;
  readonly documentFingerprint: string;
  readonly documentKey: string | null;
  readonly activeRevisionId: string | null;
  readonly controller: AbortController;
}

export interface UseOcrRunWorkflowInput {
  documentFingerprint?: string | null;
  pageScope?: OcrRunScope;
  selectedPageIndexes?: number[];
  pageCount?: number;
  pages?: OcrJobRunnerPageInput[];
  pdfBytes?: Uint8Array | null;
}

export interface UseOcrRunWorkflowResult {
  state: OcrRunWorkflowState;
  effectiveDocumentFingerprint: string;
  selectedPages: number[];
  requestedPageIndexes: number[];
  activeRequestPageIndexes: readonly number[];
  canRun: boolean;
  canClear: boolean;
  canCancel: boolean;
  isRunning: boolean;
  pipelineMode: OcrPipelineMode;
  setPipelineMode: React.Dispatch<React.SetStateAction<OcrPipelineMode>>;
  executionPolicy: OcrExecutionPolicy;
  setExecutionPolicy: React.Dispatch<React.SetStateAction<OcrExecutionPolicy>>;
  executionDiagnostics: string[];
  pipelineMessages: string[];
  errorMessage: string | null;
  estimatedMemoryBytes: number;
  batchSnapshot: OcrBatchSchedulerSnapshot<unknown> | null;
  coverageSummary: EffectiveOcrCoverageSummary;
  telemetry: OcrRasterBoundaryTelemetry | null;
  runSelectedOcr: () => Promise<void>;
  runAllOcr: () => Promise<OcrDocumentResult|undefined>;
  clearOcr: () => void;
  cancelActiveOcr: () => void;
  cancelBatchQueue: () => void;
  retryFailedBatches: () => Promise<void>;
  retryIncompletePages: () => Promise<void>;
}

function normalizeRequestedPageIndexes(
  indexes: readonly number[],
  totalPages: number,
): number[] {
  const maxPageCount = Math.max(1, totalPages);
  return [...new Set(indexes)]
    .filter((index) => Number.isInteger(index) && index >= 0 && index < maxPageCount)
    .sort((a, b) => a - b);
}

function markSnapshotCancelled(
  snapshot: OcrBatchSchedulerSnapshot<unknown> | null,
): OcrBatchSchedulerSnapshot<unknown> | null {
  if (!snapshot) return null;
  const tasks = snapshot.tasks.map((task) =>
    task.status === 'queued' || task.status === 'running'
      ? {
          ...task,
          status: 'cancelled' as const,
          errorMessage: task.errorMessage ?? 'Cancelled by user.',
        }
      : task,
  );
  const completedCount = tasks.filter((t) => t.status === 'completed').length;
  const failedCount = tasks.filter((t) => t.status === 'failed').length;
  const cancelledCount = tasks.filter((t) => t.status === 'cancelled').length;
  const totalCount = tasks.length;
  return {
    ...snapshot,
    tasks,
    status: 'cancelled',
    queuedCount: 0,
    runningCount: 0,
    completedCount,
    failedCount,
    cancelledCount,
    progress:
      totalCount > 0
        ? (completedCount + failedCount + cancelledCount) / totalCount
        : 1,
  };
}

export function useOcrRunWorkflow({
  documentFingerprint,
  pageScope,
  selectedPageIndexes = [],
  pageCount = 1,
  pages,
  pdfBytes = null,
}: UseOcrRunWorkflowInput): UseOcrRunWorkflowResult {
  const store = useOcrStore(useShallow((state) => ({
    clearOcr: state.clearOcr,
    correctedResult: state.correctedResult,
    documentFingerprint: state.documentFingerprint,
    engineId: state.engineId,
    forceOcr: state.forceOcr,
    profileId: state.profileId,
    selectedPageIndexes: state.selectedPageIndexes,
  })));

  const effectiveDocumentFingerprint =
    documentFingerprint
    ?? store.documentFingerprint
    ?? 'ocr-preview-document';

  const [isRunning, setIsRunning] = React.useState(false);
  const [pipelineMode, setPipelineMode] = React.useState<OcrPipelineMode>('main');
  const [pipelineMessages, setPipelineMessages] = React.useState<string[]>([]);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const executionPolicy = useOcrProcessingPolicy();
  const [activeAbortController, setActiveAbortController] = React.useState<AbortController | null>(null);
  const [executionDiagnostics, setExecutionDiagnostics] = React.useState<string[]>([]);
  const [estimatedMemoryBytes, setEstimatedMemoryBytes] = React.useState(0);
  const [batchSnapshot, setBatchSnapshot] = React.useState<OcrBatchSchedulerSnapshot<unknown> | null>(null);
  const [activeRequestPageIndexes, setActiveRequestPageIndexes] = React.useState<readonly number[]>([]);
  const [telemetry, setTelemetry] = React.useState<OcrRasterBoundaryTelemetry | null>(null);
  const generationRef = React.useRef(0);
  const activeRunRef = React.useRef<ActiveOcrRunOwner | null>(null);
  const frozenRequestRef = React.useRef<FrozenOcrRunRequest | null>(null);

  const isCurrentRun = React.useCallback((run: ActiveOcrRunOwner): boolean => {
    const session = useSessionStore.getState();
    return activeRunRef.current === run
      && run.generation === generationRef.current
      && !run.controller.signal.aborted
      && session.documentKey === run.documentKey
      && session.activeRevisionId === run.activeRevisionId
      && (!session.documentKey || session.documentKey === run.documentFingerprint);
  }, []);

  React.useEffect(() => {
    const release = useSessionStore.subscribe((session) => {
      const frozen = frozenRequestRef.current;
      if (
        frozen
        && (session.documentKey !== frozen.documentKey
          || session.activeRevisionId !== frozen.activeRevisionId)
      ) {
        frozenRequestRef.current = null;
      }

      const run = activeRunRef.current;
      if (!run) return;
      if (
        session.documentKey === run.documentKey
        && session.activeRevisionId === run.activeRevisionId
      ) return;
      generationRef.current += 1;
      activeRunRef.current = null;
      frozenRequestRef.current = null;
      run.controller.abort();
      setActiveAbortController(null);
      setIsRunning(false);
      setErrorMessage(null);
    });
    return release;
  }, []);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- new document identity invalidates old OCR presentation.
    setIsRunning(false);
    setErrorMessage(null);
    setTelemetry(null);
    frozenRequestRef.current = null;
    return () => {
      generationRef.current += 1;
      const run = activeRunRef.current;
      activeRunRef.current = null;
      frozenRequestRef.current = null;
      run?.controller.abort();
    };
  }, [effectiveDocumentFingerprint]);

  const selectedPages = React.useMemo(
    () => selectedPageIndexes.length > 0
      ? selectedPageIndexes
      : store.selectedPageIndexes,
    [selectedPageIndexes, store.selectedPageIndexes],
  );

  const requestedPageIndexes = React.useMemo(() => {
    const maxPageCount = Math.max(1, pageCount);
    if (pageScope === 'selected') {
      return normalizeRequestedPageIndexes(selectedPageIndexes, maxPageCount);
    }
    if (pageScope === 'current') {
      const normalized = normalizeRequestedPageIndexes(selectedPageIndexes, maxPageCount);
      return normalized.length > 0 ? [normalized[0]] : [0];
    }
    if (pageScope === 'all') {
      return Array.from({ length: maxPageCount }, (_, index) => index);
    }
    return selectedPages.length > 0
      ? normalizeRequestedPageIndexes(selectedPages, maxPageCount)
      : Array.from({ length: maxPageCount }, (_, index) => index);
  }, [pageCount, pageScope, selectedPageIndexes, selectedPages]);

  const effectiveScope: OcrRunScope = pageScope
    ?? (selectedPages.length > 0 && selectedPages.length < Math.max(1, pageCount)
      ? 'selected'
      : 'all');

  const currentDocumentResult =
    store.correctedResult?.documentFingerprint === effectiveDocumentFingerprint
      ? store.correctedResult
      : null;

  const coverageSummary = React.useMemo(
    () => resolveEffectiveOcrCoverage(currentDocumentResult, { isRunning }),
    [currentDocumentResult, isRunning],
  );

  const hasCurrentDocumentResult = Boolean(currentDocumentResult);
  const hasInputSource = Boolean(pdfBytes || (pages && pages.length > 0));

  const state: OcrRunWorkflowState = isRunning
    ? 'running'
    : errorMessage
      ? 'error'
      : hasCurrentDocumentResult
        ? 'complete'
        : hasInputSource && requestedPageIndexes.length > 0
          ? 'ready'
          : 'idle';

  const canRun = !isRunning && hasInputSource && requestedPageIndexes.length > 0;
  const canClear = !isRunning;
  const canCancel = isRunning || Boolean(activeAbortController);

  const cancelActiveOcr = React.useCallback(() => {
    const run = activeRunRef.current;
    if (!run && !isRunning && !activeAbortController) return;

    generationRef.current += 1;
    activeRunRef.current = null;
    run?.controller.abort();
    activeAbortController?.abort();
    setActiveAbortController(null);
    setBatchSnapshot((snapshot) => markSnapshotCancelled(snapshot));

    const ocrStore = useOcrStore.getState();
    const settledResult = ocrStore.result;
    if (
      settledResult
      && settledResult.documentFingerprint === effectiveDocumentFingerprint
      && settledResult.coverage
    ) {
      const finalizedCoverage = applyOutcomesToOcrDocumentCoverage(
        settledResult.coverage,
        [],
        { terminal: true, runCancelled: true },
      );
      ocrStore.setOcrResult({
        ...settledResult,
        coverage: finalizedCoverage,
      });
    }

    setIsRunning(false);
    setErrorMessage('OCR job cancelled.');
  }, [activeAbortController, effectiveDocumentFingerprint, isRunning]);

  const cancelBatchQueue = React.useCallback(() => {
    cancelActiveOcr();
  }, [cancelActiveOcr]);

  const executeOcrRequest = React.useCallback(async (params: {
    request: FrozenOcrRunRequest;
    targetPageIndexes: number[];
    existingResult: OcrDocumentResult | null;
    freshRun?: boolean;
  }) => {
    const { request, targetPageIndexes, existingResult, freshRun } = params;
    const normalizedTargets = normalizeRequestedPageIndexes(
      targetPageIndexes,
      request.totalPages,
    );
    if (normalizedTargets.length === 0) {
      return;
    }

    setActiveRequestPageIndexes(normalizedTargets);
    const plan = createOcrExecutionPlan({
      requestedPageIndexes: normalizedTargets,
      totalPages: request.totalPages,
      policy: request.policy,
    });

    setEstimatedMemoryBytes(plan.estimatedRasterMemoryBytes);
    setExecutionDiagnostics(plan.diagnostics.map((diagnostic) => diagnostic.message));

    if (plan.diagnostics.some((diagnostic) => diagnostic.level === 'error')) {
      setErrorMessage(
        plan.diagnostics.find((diagnostic) => diagnostic.level === 'error')?.message
          ?? 'OCR execution plan failed.',
      );
      setIsRunning(false);
      return;
    }

    const previousResult = freshRun
      ? prepareOcrSubsetReread({
          result: existingResult,
          documentFingerprint: request.documentFingerprint,
          revisionId: request.activeRevisionId,
          engineId: request.engineId,
          totalPages: request.totalPages,
          pageIndexes: plan.allowedPageIndexes,
          pageIdsByIndex: request.pageIdsByIndex,
        })
      : existingResult;
    if (freshRun) {
      useOcrStore.getState().setOcrResult(previousResult);
    }

    const controller = new AbortController();
    const run: ActiveOcrRunOwner = {
      generation: ++generationRef.current,
      documentFingerprint: request.documentFingerprint,
      documentKey: request.documentKey,
      activeRevisionId: request.activeRevisionId,
      controller,
    };
    activeRunRef.current = run;
    setActiveAbortController(controller);

    try {
      const finalResult = await runFinalOcrIntegrationJob({
        id: `ocr-job-${Date.now()}`,
        documentFingerprint: request.documentFingerprint,
        revisionId: request.activeRevisionId,
        scope: request.scope,
        pageIdsByIndex: request.pageIdsByIndex,
        existingResult: previousResult,
        engineId: request.engineId,
        requestedProfileId: request.profileId,
        forceOcr: request.forceOcr,
        mode: request.pipelineMode,
        pdfBytes: request.pdfBytes,
        explicitPages: request.explicitPages,
        requestedPageIndexes: normalizedTargets,
        totalPages: request.totalPages,
        policy: request.policy,
        batchConcurrency: 1,
        signal: controller.signal,
        onDiagnostic: (diagnostic) => {
          if (!isCurrentRun(run)) return;
          if (diagnostic.code === 'OCR_FINAL_BATCH_TIMEOUT_BUDGET') {
            setExecutionDiagnostics((current) => [...current, diagnostic.message]);
            return;
          }
          setPipelineMessages((current) => [
            ...current.slice(-8),
            diagnostic.message,
          ]);
        },
        onIncrementalResult: (incrementalResult) => {
          if (!isCurrentRun(run)) return;
          useOcrStore.getState().setOcrResult(incrementalResult);
        },
        onBatchSnapshot: (snapshot) => {
          if (isCurrentRun(run)) setBatchSnapshot(snapshot);
        },
        onBatchCheckpoint: (_task, batchResult, batchIndex) => {
          if (!isCurrentRun(run)) return;
          setPipelineMessages((current) => [
            ...current.slice(-8),
            `Batch ${batchIndex + 1} checkpoint saved (${batchResult.pages.length} page(s)).`,
          ]);
        },
        onRecycleWorker: (batchIndex) => {
          if (!isCurrentRun(run)) return;
          setPipelineMessages((current) => [
            ...current.slice(-8),
            `Worker memory recycled after batch ${batchIndex + 1}.`,
          ]);
        },
        onProgress: (snapshot) => {
          if (isCurrentRun(run)) {
            useOcrStore.getState().applyOcrJobSnapshot(snapshot);
          }
        },
      });

      if (!isCurrentRun(run)) return;

      useOcrStore.getState().setOcrResult(finalResult.result);
      setTelemetry(finalResult.telemetry);

      const { incompletePageIndexes, affectedPageNumbers } = resolveEffectiveOcrCoverage(finalResult.result);
      const incompleteTargets = incompletePageIndexes.filter((pageIndex) => normalizedTargets.includes(pageIndex));
      if (finalResult.cancelled) {
        setErrorMessage('OCR job cancelled.');
      } else if (incompleteTargets.length > 0) {
        const affectedList = incompleteTargets.map((pageIndex) => pageIndex + 1).join(', ');
        setErrorMessage(
          'OCR incomplete for page(s) ' + affectedList + '. Retry incomplete pages or download partial Markdown.',
        );
      } else if (affectedPageNumbers.length > 0) {
        setErrorMessage(
          'Earlier OCR is incomplete for page(s) ' + affectedPageNumbers.join(', ') + '. Select those pages to read them again.',
        );
      } else {
        setErrorMessage(null);
      }

      setPipelineMessages((current) => [
        ...current.slice(-8),
        `OCR completed through ${finalResult.mode}.`,
      ]);
      return finalResult.cancelled?undefined:finalResult.result;
    } catch (error) {
      if (isCurrentRun(run)) {
        const ocrStore = useOcrStore.getState();
        const stagedResult = ocrStore.result;
        if (freshRun && previousResult && stagedResult?.coverage) {
          ocrStore.setOcrResult({
            ...stagedResult,
            coverage: applyOutcomesToOcrDocumentCoverage(stagedResult.coverage, [], { terminal: true }),
          });
        }
        setErrorMessage(
          error instanceof Error
            ? error.message
            : 'OCR job failed.',
        );
      }
    } finally {
      if (activeRunRef.current === run) {
        activeRunRef.current = null;
        setActiveAbortController(null);
        setIsRunning(false);
      }
    }
  }, [isCurrentRun]);

  const buildFrozenRequest = React.useCallback((
    pageIndexes: number[],
    scopeOverride?: OcrRunScope,
  ): FrozenOcrRunRequest => {
    const total = Math.max(1, pageCount);
    const normalized = normalizeRequestedPageIndexes(pageIndexes, total);
    const session = useSessionStore.getState();
    const pageGraph = session.pageGraph;
    const pageIdsByIndex: Array<PageId | null> = Array.from(
      { length: total },
      (_, idx) => (pageGraph ? (pageAtPhysicalIndex(pageGraph, idx)?.pageId ?? null) : null),
    );
    return {
      documentFingerprint: effectiveDocumentFingerprint,
      documentKey: session.documentKey,
      activeRevisionId: session.activeRevisionId,
      scope: scopeOverride ?? effectiveScope,
      requestedPageIndexes: normalized,
      pageIdsByIndex,
      totalPages: total,
      policy: createOcrExecutionPolicy({
        ...executionPolicy,
        preprocessing: executionPolicy.preprocessing && { ...executionPolicy.preprocessing },
        languageHints: executionPolicy.languageHints && [...executionPolicy.languageHints],
      }),
      pipelineMode,
      engineId: store.engineId,
      profileId: store.profileId,
      forceOcr: store.forceOcr,
      pdfBytes,
      explicitPages: pages,
    };
  }, [
    effectiveDocumentFingerprint,
    effectiveScope,
    executionPolicy,
    pageCount,
    pages,
    pdfBytes,
    pipelineMode,
    store.engineId,
    store.forceOcr,
    store.profileId,
  ]);

  const retryIncompletePages = React.useCallback(async () => {
    if (isRunning || activeRunRef.current) return;

    const session = useSessionStore.getState();
    const frozen = frozenRequestRef.current;
    const canReuseFrozen =
      frozen !== null
      && frozen.documentFingerprint === effectiveDocumentFingerprint
      && frozen.documentKey === session.documentKey
      && frozen.activeRevisionId === session.activeRevisionId;
    const ocrState = useOcrStore.getState();
    const matchingEngine = canReuseFrozen ? frozen.engineId : ocrState.engineId;
    const existingResult =
      ocrState.result?.documentFingerprint === effectiveDocumentFingerprint
        && ocrState.result.coverage?.revisionId === session.activeRevisionId
        && ocrState.result.engineId === matchingEngine
        ? ocrState.result
        : null;

    let targetPageIndexes: number[] = [];
    if (existingResult) {
      targetPageIndexes = resolveEffectiveOcrCoverage(existingResult).incompletePageIndexes;
    }
    if (targetPageIndexes.length === 0 && batchSnapshot && canReuseFrozen) {
      targetPageIndexes = createRetryTasksFromFailedBatches(batchSnapshot)
        .flatMap((task) => task.pageIndexes);
    }

    const total = Math.max(1, pageCount);
    const normalizedTargets = normalizeRequestedPageIndexes(targetPageIndexes, total)
      .filter((pageIndex) => !canReuseFrozen || frozen.requestedPageIndexes.includes(pageIndex));
    if (normalizedTargets.length === 0) return;

    const request = canReuseFrozen
      ? {
        ...frozen,
        policy: {
          ...frozen.policy,
          timeoutMs: executionPolicy.timeoutMs,
          timeoutPerAdditionalPageMs: executionPolicy.timeoutPerAdditionalPageMs,
        },
      }
      : buildFrozenRequest(normalizedTargets);
    frozenRequestRef.current = request;

    setIsRunning(true);
    setErrorMessage(null);
    await executeOcrRequest({
      request,
      targetPageIndexes: normalizedTargets,
      existingResult,
    });
  }, [
    batchSnapshot,
    buildFrozenRequest,
    effectiveDocumentFingerprint,
    executionPolicy.timeoutMs,
    executionPolicy.timeoutPerAdditionalPageMs,
    executeOcrRequest,
    isRunning,
    pageCount,
  ]);

  const retryFailedBatches = retryIncompletePages;

  const runOcrScope=React.useCallback(async (indexes:number[],scope:OcrRunScope) => {
    if (isRunning || activeRunRef.current || !hasInputSource) return;

    const request = buildFrozenRequest(indexes, scope);
    if (request.requestedPageIndexes.length === 0) return;
    frozenRequestRef.current = request;

    setIsRunning(true);
    setErrorMessage(null);
    setExecutionDiagnostics([]);
    setPipelineMessages([]);
    setTelemetry(null);
    setBatchSnapshot(null);

    return executeOcrRequest({
      request,
      targetPageIndexes: request.requestedPageIndexes,
      existingResult: useOcrStore.getState().result,
      freshRun: true,
    });
  },[buildFrozenRequest,isRunning,hasInputSource,executeOcrRequest]);
  const runSelectedOcr=React.useCallback(async()=>{if(canRun)await runOcrScope(requestedPageIndexes,effectiveScope);},[canRun,runOcrScope,requestedPageIndexes,effectiveScope]);
  const runAllOcr=React.useCallback(()=>runOcrScope(Array.from({length:pageCount},(_,i)=>i),'all'),[runOcrScope,pageCount]);

  const clearOcr = React.useCallback(() => {
    if (!canClear) return;

    store.clearOcr();
    frozenRequestRef.current = null;
    setErrorMessage(null);
    setExecutionDiagnostics([]);
    setPipelineMessages([]);
    setEstimatedMemoryBytes(0);
    setBatchSnapshot(null);
    setTelemetry(null);
  }, [canClear, store]);

  return {
    state,
    effectiveDocumentFingerprint,
    selectedPages,
    requestedPageIndexes,
    activeRequestPageIndexes: isRunning ? activeRequestPageIndexes : [],
    canRun,
    canClear,
    canCancel,
    isRunning,
    pipelineMode,
    setPipelineMode,
    executionPolicy,
    setExecutionPolicy: updateOcrProcessingPolicy,
    executionDiagnostics,
    pipelineMessages,
    errorMessage,
    estimatedMemoryBytes,
    batchSnapshot,
    coverageSummary,
    telemetry,
    runSelectedOcr,
    runAllOcr,
    clearOcr,
    cancelActiveOcr,
    cancelBatchQueue,
    retryFailedBatches,
    retryIncompletePages,
  };
}
