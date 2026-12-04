import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { applyOutcomesToOcrDocumentCoverage, createInitialOcrDocumentCoverage } from '@/core/ocr/ocrCoverage';
import type { OcrDocumentResult } from '@/core/ocr/types';
import { applyOcrProcessingProfile, getOcrProcessingPolicy } from '@/core/ocr/ocrProcessingPreferences';
import { useSessionStore } from '@/core/session/store';
import { runFinalOcrIntegrationJob } from '@/core/ocr/ocrFinalIntegration';
import { useOcrRunWorkflow } from './useOcrRunWorkflow';

vi.mock('@/core/ocr/ocrFinalIntegration', () => ({
  runFinalOcrIntegrationJob: vi.fn(),
}));

type FinishedJob = Awaited<ReturnType<typeof runFinalOcrIntegrationJob>>;

function pendingJob() {
  let resolve!: (value: FinishedJob) => void;
  const promise = new Promise<FinishedJob>((accept) => { resolve = accept; });
  return { promise, resolve };
}

function completedJob(documentFingerprint: string): FinishedJob {
  return {
    id: 'late-job',
    documentFingerprint,
    mode: 'main',
    result: {
      documentFingerprint,
      createdAt: '2026-11-19T00:00:00.000Z',
      engineId: 'mock',
      profileId: 'clean-scan',
      pages: [],
      diagnostics: [],
    },
  } as unknown as FinishedJob;
}

const pageInputs = [{
  pageIndex: 0,
  imageBytes: new Uint8Array([1, 2, 3]),
  width: 595,
  height: 842,
  imageCount: 1,
}];

function mountOwner() {
  return renderHook(() => useOcrRunWorkflow({
    documentFingerprint: 'doc-A',
    pageCount: 1,
    selectedPageIndexes: [0],
    pages: pageInputs,
  }));
}

function earlierPageResults(revisionId = 'revision-A'): OcrDocumentResult {
  const requestedPageIndexes = [0, 1, 3];
  return {
    ...completedJob('doc-A').result,
    pages: [0, 1].map((pageIndex) => ({
      pageIndex,
      pageNumber: pageIndex + 1,
      status: 'complete',
      width: 595,
      height: 842,
      lines: [],
      blocks: [],
      diagnostics: [],
    })),
    coverage: applyOutcomesToOcrDocumentCoverage(createInitialOcrDocumentCoverage({
      documentFingerprint: 'doc-A',
      revisionId,
      scope: 'selected',
      requestedPageIndexes,
    }), requestedPageIndexes.map((pageIndex) => ({
      pageIndex,
      pageNumber: pageIndex + 1,
      status: pageIndex === 3 ? 'failed' : 'completed',
      sourceKind: pageIndex === 3 ? 'none' : 'ocr',
      usableOutput: pageIndex !== 3,
    })), { terminal: true }),
  };
}

function mountSubsetRun() {
  return renderHook(() => useOcrRunWorkflow({
    documentFingerprint: 'doc-A',
    pageCount: 4,
    pageScope: 'selected',
    selectedPageIndexes: [1, 2],
    pages: [1, 2].map((pageIndex) => ({ ...pageInputs[0], pageIndex })),
  }));
}

describe('WP-05 OCR async run owner and cancellation', () => {
  beforeEach(() => {
    vi.mocked(runFinalOcrIntegrationJob).mockReset();
    useSessionStore.getState().clearDocument();
    useOcrStore.getState().clearOcr();
    useSessionStore.setState({
      documentKey: 'doc-A',
      activeRevisionId: 'revision-A',
    });
  });

  it('shares the page policy across panels and clears it when the same PDF is reopened', () => {
    const hook = mountOwner();
    act(() => hook.result.current.setExecutionPolicy(previous => ({
      ...previous, rasterScale: 3.5, domainLexicon: 'engineering',
    })));
    expect(getOcrProcessingPolicy()).toMatchObject({ rasterScale: 3.5, domainLexicon: 'engineering' });
    hook.unmount();

    const reopenedPanel = mountOwner();
    expect(reopenedPanel.result.current.executionPolicy.rasterScale).toBe(3.5);
    act(() => {
      useSessionStore.getState().clearDocument();
      useSessionStore.setState({ documentKey: 'doc-A', activeRevisionId: 'revision-A' });
    });
    expect(reopenedPanel.result.current.executionPolicy.rasterScale).not.toBe(3.5);
    expect(reopenedPanel.result.current.executionPolicy.rasterScale).toBe(getOcrProcessingPolicy().rasterScale);
    reopenedPanel.unmount();
  });

  it('passes profile defaults and explicit overrides into the next page OCR request', async () => {
    vi.mocked(runFinalOcrIntegrationJob).mockResolvedValue(completedJob('doc-A'));
    const hook = mountOwner();
    act(() => {
      hook.result.current.setExecutionPolicy(policy => ({ ...policy, languageHints: ['eng', 'deu'] }));
      applyOcrProcessingProfile('low-quality-scan');
    });
    expect(hook.result.current.executionPolicy).toMatchObject({
      preset: 'accurate', preprocessing: { mode: 'unsharp-sauvola' },
      domainLexicon: 'general', languageHints: ['eng', 'deu'],
    });

    act(() => {
      hook.result.current.setExecutionPolicy(policy => ({ ...policy, preprocessing: { mode: 'contrast' } }));
    });
    await act(async () => { await hook.result.current.runSelectedOcr(); });
    expect(vi.mocked(runFinalOcrIntegrationJob).mock.calls[0]?.[0]).toMatchObject({
      requestedProfileId: 'low-quality-scan',
      policy: { preset: 'accurate', preprocessing: { mode: 'contrast' }, domainLexicon: 'general' },
    });
  });

  it('does not commit a late successful result or overwrite cancellation feedback', async () => {
    const deferred = pendingJob();
    vi.mocked(runFinalOcrIntegrationJob).mockReturnValue(deferred.promise);
    const hook = mountOwner();
    act(() => { void hook.result.current.runSelectedOcr(); });
    expect(vi.mocked(runFinalOcrIntegrationJob)).toHaveBeenCalledTimes(1);

    act(() => { hook.result.current.cancelActiveOcr(); });
    expect(hook.result.current.isRunning).toBe(false);
    expect(hook.result.current.errorMessage).toBe('OCR job cancelled.');

    await act(async () => { deferred.resolve(completedJob('doc-A')); await deferred.promise; });
    expect(useOcrStore.getState().result).toBeNull();
    expect(hook.result.current.errorMessage).toBe('OCR job cancelled.');
    hook.unmount();
  });

  it('rejects late progress/completion when an unrelated document replaces the source', async () => {
    const deferred = pendingJob();
    vi.mocked(runFinalOcrIntegrationJob).mockReturnValue(deferred.promise);
    const hook = mountOwner();
    act(() => { void hook.result.current.runSelectedOcr(); });

    const call = vi.mocked(runFinalOcrIntegrationJob).mock.calls[0]?.[0];
    expect(call?.signal?.aborted).toBe(false);

    act(() => {
      useSessionStore.setState({
        documentKey: 'doc-B',
        activeRevisionId: 'revision-B',
      });
    });
    expect(call?.signal?.aborted).toBe(true);
    expect(hook.result.current.isRunning).toBe(false);

    act(() => {
      call?.onDiagnostic?.({
        level: 'info', code: 'OCR_FINAL_BATCH_RUN_COMPLETED',
        message: 'late old-document progress',
      });
    });
    await act(async () => { deferred.resolve(completedJob('doc-A')); await deferred.promise; });
    expect(useOcrStore.getState().result).toBeNull();
    expect(hook.result.current.pipelineMessages).not.toContain('late old-document progress');
    hook.unmount();
  });

  it('aborts when the working revision changes without changing the document key', async () => {
    const deferred = pendingJob();
    vi.mocked(runFinalOcrIntegrationJob).mockReturnValue(deferred.promise);
    const hook = mountOwner();
    act(() => { void hook.result.current.runSelectedOcr(); });
    const call = vi.mocked(runFinalOcrIntegrationJob).mock.calls[0]?.[0];

    act(() => {
      useSessionStore.setState({ activeRevisionId: 'revision-new' });
    });
    expect(call?.signal?.aborted).toBe(true);
    expect(hook.result.current.isRunning).toBe(false);
    await act(async () => { deferred.resolve(completedJob('doc-A')); await deferred.promise; });
    expect(useOcrStore.getState().result).toBeNull();
    hook.unmount();
  });

  it('aborts on unmount and refuses an engine that settles after its view disappears', async () => {
    const deferred = pendingJob();
    vi.mocked(runFinalOcrIntegrationJob).mockReturnValue(deferred.promise);
    const hook = mountOwner();
    act(() => { void hook.result.current.runSelectedOcr(); });
    const call = vi.mocked(runFinalOcrIntegrationJob).mock.calls[0]?.[0];
    hook.unmount();
    expect(call?.signal?.aborted).toBe(true);
    await act(async () => { deferred.resolve(completedJob('doc-A')); await deferred.promise; });
    expect(useOcrStore.getState().result).toBeNull();
  });

  it('retains untouched pages during a subset reread and retries only the latest frozen scope', async () => {
    const previous = earlierPageResults();
    useOcrStore.getState().setOcrResult(previous);
    const deferred = pendingJob();
    vi.mocked(runFinalOcrIntegrationJob).mockReturnValueOnce(deferred.promise);
    const hook = mountSubsetRun();

    act(() => { void hook.result.current.runSelectedOcr(); });
    const call = vi.mocked(runFinalOcrIntegrationJob).mock.calls[0]?.[0];
    expect(call?.requestedPageIndexes).toEqual([1, 2]);
    expect(call?.existingResult?.coverage?.requestedPageIndexes).toEqual([0, 1, 2, 3]);
    expect(useOcrStore.getState().result?.pages).toEqual([previous.pages[0]]);
    expect(useOcrStore.getState().result?.coverage?.outcomes.map(({ status }) => status))
      .toEqual(['completed', 'pending', 'pending', 'failed']);

    act(() => hook.result.current.cancelActiveOcr());
    await act(async () => { deferred.resolve(completedJob('doc-A')); await deferred.promise; });
    expect(useOcrStore.getState().result?.pages).toEqual([previous.pages[0]]);
    expect(useOcrStore.getState().result?.coverage?.outcomes.map(({ status }) => status))
      .toEqual(['completed', 'cancelled', 'cancelled', 'failed']);

    vi.mocked(runFinalOcrIntegrationJob).mockResolvedValueOnce(completedJob('doc-A'));
    await act(async () => hook.result.current.retryIncompletePages());
    expect(vi.mocked(runFinalOcrIntegrationJob).mock.calls[1]?.[0].requestedPageIndexes).toEqual([1, 2]);
  });

  it.each(['stale revision', 'different engine', 'no coverage'])('does not merge results with %s', async (caseName) => {
    const previous = earlierPageResults(caseName === 'stale revision' ? 'revision-B' : 'revision-A');
    useOcrStore.getState().setOcrResult({
      ...previous,
      ...(caseName === 'no coverage' ? { coverage: undefined } : {}),
      ...(caseName === 'different engine' ? { engineId: 'tesseract-js' } : {}),
    });
    const hook = mountSubsetRun();
    vi.mocked(runFinalOcrIntegrationJob).mockResolvedValueOnce(completedJob('doc-A'));

    await act(async () => hook.result.current.runSelectedOcr());
    expect(vi.mocked(runFinalOcrIntegrationJob).mock.calls[0]?.[0].existingResult).toBeNull();
  });

  it('settles the new targets as failed if a subset reread rejects before publishing results', async () => {
    const previous = earlierPageResults();
    useOcrStore.getState().setOcrResult(previous);
    vi.mocked(runFinalOcrIntegrationJob).mockRejectedValueOnce(new Error('Could not prepare the OCR run.'));
    const hook = mountSubsetRun();

    await act(async () => hook.result.current.runSelectedOcr());
    expect(hook.result.current.errorMessage).toBe('Could not prepare the OCR run.');
    expect(useOcrStore.getState().result?.pages).toEqual([previous.pages[0]]);
    expect(useOcrStore.getState().result?.coverage?.outcomes.map(({ status }) => status))
      .toEqual(['completed', 'failed', 'failed', 'failed']);
  });

  it('retains settled incremental pages on user cancel and retries only incomplete pages with frozen settings', async () => {
    const deferred = pendingJob();
    vi.mocked(runFinalOcrIntegrationJob).mockReturnValueOnce(deferred.promise);

    const partialIncremental = {
      documentFingerprint: 'doc-A',
      createdAt: '2026-11-27T00:00:00.000Z',
      engineId: 'mock',
      profileId: 'clean-scan' as const,
      pages: [{
        status: 'complete' as const,
        pageIndex: 0,
        pageNumber: 1,
        width: 595,
        height: 842,
        words: [{ id: 'w0', pageIndex: 0, text: 'Settled', normalizedText: 'settled', confidence: 0.9, bbox: { x: 1, y: 1, width: 10, height: 10 } }],
        lines: [],
        blocks: [{ id: 'b0', type: 'paragraph' as const, text: 'Settled', rect: { x: 1, y: 1, width: 10, height: 10 } }],
        diagnostics: [],
      }],
      diagnostics: [],
      coverage: {
        schemaVersion: 1 as const,
        documentFingerprint: 'doc-A',
        revisionId: 'revision-A',
        scope: 'all' as const,
        requestedPageIndexes: [0, 1],
        verified: true,
        outcomes: [
          { pageIndex: 0, pageNumber: 1, status: 'completed' as const, sourceKind: 'ocr' as const, usableOutput: true },
          { pageIndex: 1, pageNumber: 2, status: 'pending' as const, sourceKind: 'none' as const, usableOutput: false },
        ],
        counts: { requested: 2, completed: 1, blank: 0, failed: 0, timedOut: 0, cancelled: 0, pending: 1, incomplete: 1, usable: 1 },
        terminalState: 'running' as const,
      },
    };

    const hook = renderHook(() => useOcrRunWorkflow({
      documentFingerprint: 'doc-A',
      pageCount: 2,
      selectedPageIndexes: [0, 1],
      pages: [
        pageInputs[0],
        { ...pageInputs[0], pageIndex: 1 },
      ],
    }));

    act(() => { void hook.result.current.runSelectedOcr(); });
    const firstCall = vi.mocked(runFinalOcrIntegrationJob).mock.calls[0]?.[0];
    act(() => {
      firstCall?.onIncrementalResult?.(partialIncremental);
    });
    expect(useOcrStore.getState().result?.pages).toHaveLength(1);

    // Change engine after run started; frozen request must preserve original 'mock' engine for retry
    act(() => {
      useOcrStore.getState().setOcrEngineId('tesseract-js');
      hook.result.current.cancelActiveOcr();
    });

    expect(hook.result.current.errorMessage).toBe('OCR job cancelled.');
    expect(useOcrStore.getState().result?.pages).toHaveLength(1);
    expect(useOcrStore.getState().result?.coverage?.terminalState).toBe('partial');
    expect(useOcrStore.getState().result?.coverage?.counts.cancelled).toBe(1);
    expect(hook.result.current.coverageSummary.downloadMode).toBe('partial');
    act(() => hook.result.current.setExecutionPolicy({
      ...hook.result.current.executionPolicy,
      rasterScale: 4,
      timeoutMs: 120_000,
      timeoutPerAdditionalPageMs: 30_000,
    }));

    vi.mocked(runFinalOcrIntegrationJob).mockResolvedValueOnce({
      id: 'retry-job',
      documentFingerprint: 'doc-A',
      mode: 'main',
      batchPlan: {
        resolvedMode: {
          requestedMode: 'main',
          effectiveMode: 'main',
          option: {
            id: 'main',
            label: 'Main thread',
            description: 'Main thread OCR.',
            usesWorkerRaster: false,
            usesWorkerOcr: false,
            recommendedFor: 'Tests',
          },
          diagnostics: [],
        },
        rasterPlanKind: 'explicit-pages',
        pageIndexes: [1],
        pageInputs: [],
        batchTasks: [],
        diagnostics: [],
      },
      result: {
        ...partialIncremental,
        pages: [
          partialIncremental.pages[0],
          { ...partialIncremental.pages[0], pageIndex: 1, pageNumber: 2 },
        ],
        coverage: {
          ...partialIncremental.coverage,
          outcomes: [
            partialIncremental.coverage.outcomes[0],
            { pageIndex: 1, pageNumber: 2, status: 'completed', sourceKind: 'ocr', usableOutput: true },
          ],
          counts: { requested: 2, completed: 2, blank: 0, failed: 0, timedOut: 0, cancelled: 0, pending: 0, incomplete: 0, usable: 2 },
          terminalState: 'completed',
        },
      },
      diagnostics: [],
      batchSnapshot: { status: 'completed', totalCount: 1, queuedCount: 0, runningCount: 0, completedCount: 1, failedCount: 0, cancelledCount: 0, progress: 1, tasks: [], diagnostics: [] },
      telemetry: { peakSimultaneousRasterPages: 1, peakSimultaneousRasterBytes: 3, currentLiveRasterPages: 0, currentLiveRasterBytes: 0, batchesMeasured: [] },
      cancelled: false,
    });

    await act(async () => {
      await hook.result.current.retryIncompletePages();
    });

    const retryCall = vi.mocked(runFinalOcrIntegrationJob).mock.calls[1]?.[0];
    expect(retryCall?.requestedPageIndexes).toEqual([1]);
    expect(retryCall?.engineId).toBe('mock');
    expect(retryCall?.policy).toMatchObject({
      rasterScale: firstCall?.policy.rasterScale,
      timeoutMs: 120_000,
      timeoutPerAdditionalPageMs: 30_000,
    });
    expect(hook.result.current.coverageSummary.downloadMode).toBe('complete');
    hook.unmount();
  });
});
