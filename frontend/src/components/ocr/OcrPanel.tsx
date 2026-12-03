import React from 'react';
import { beginOcrAreaSelection } from '@/core/ocr/ocrWorkspaceActions';
import { Button } from '@/components/ui/Button';
import type {
  OcrJobRunnerPageInput,
} from '@/core/ocr/ocrJobRunner';
import { useShallow } from 'zustand/react/shallow';
import { useOcrStore } from '@/core/ocr/ocrStore';
import {
  doesOcrResultNeedViewportRecovery,
  recoverStoreOcrViewportsFromMatchingPdf,
} from '@/core/ocr/ocrViewportRecovery';
import { useSessionStore } from '@/core/session/store';
import { listOcrProfiles } from '@/core/ocr/ocrProfiles';
import { defaultOcrEngineRegistry } from '@/core/ocr/engines/ocrEngineRegistry';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import {
  createOcrWriterInsertionQueue,
  type OcrWriterInsertionQueueState,
} from '@/core/ocr/ocrWriterInsertion';
import { OcrProgressPanel } from './OcrProgressPanel';
import { OcrSearchablePdfExportPanel } from './OcrSearchablePdfExportPanel';
import { OcrStructuredExportPanel } from './OcrStructuredExportPanel';
import { OcrProjectRestorePanel } from './OcrProjectRestorePanel';
import type { OcrProjectPayloadV1 } from '@/core/ocr/ocrProjectCodec';
import { OcrExecutionSettingsPanel } from './OcrExecutionSettingsPanel';
import { OcrBatchQueuePanel } from './OcrBatchQueuePanel';
import { OcrPipelineModePanel } from './OcrPipelineModePanel';
import {
  OcrDiagnosticsSection,
  OcrExportSection,
  OcrProjectSection,
  OcrReviewSection,
  OcrRunSection,
  type OcrDiagnosticsMessage,
} from './sections';
import {
  OcrEngineControls,
  OcrRunActions,
} from './workflow/OcrRunControls';
import { useOcrRunWorkflow } from './workflow/useOcrRunWorkflow';
import { OcrReviewWorkspace } from './workflow/OcrReviewWorkspace';
import {
  OcrPageScopeControl,
  describeOcrPages,
  useOcrPageScope,
  type OcrPageScope,
} from './workflow/OcrPageScopeControl';

export interface OcrPanelProps {
  documentFingerprint?: string | null;
  selectedPageIndexes?: number[];
  initialPageScope?: OcrPageScope;
  pageCount?: number;
  currentPageIndex?: number;

  /**
   * Real raster inputs can be supplied later by PDF.js page rendering.
   * For now, Phase 8 can run mock OCR with generated placeholder page inputs.
   */
  pages?: OcrJobRunnerPageInput[];

  /**
   * Future Writer integration point.
   * Caller can connect this to writerV2Store insertion actions.
   */
  onInsertWriterElements?: (
    elements: WriterElementV2[],
  ) => void | Promise<void>;

  /**
   * Optional original PDF bytes for searchable PDF export.
   */
  pdfBytes?: Uint8Array | null;

  /**
   * Caller can download/save the output.
   */
  onSearchablePdfExported?: (bytes: Uint8Array) => void;

  /**
   * Optional project payload for restoration tab.
   */
  projectPayload?: OcrProjectPayloadV1 | null;
}

export const OcrPanel: React.FC<OcrPanelProps> = ({
  documentFingerprint,
  selectedPageIndexes = [],
  initialPageScope,
  pageCount = 1,
  currentPageIndex = 0,
  pages,
  onInsertWriterElements,
  pdfBytes = null,
  onSearchablePdfExported,
  projectPayload = null,
}) => {
  const store = useOcrStore(useShallow((state) => ({
    activeJobId: state.activeJobId,
    correctedResult: state.correctedResult,
    corrections: state.corrections,
    engineId: state.engineId,
    admissionNotice: state.admissionNotice,
    forceOcr: state.forceOcr,
    jobs: state.jobs,
    profileId: state.profileId,
    lowConfidenceWords: state.lowConfidenceWords,
    regions: state.regions,
    sourceFingerprintMismatch: state.sourceFingerprintMismatch,
    setForceOcr: state.setForceOcr,
    setOcrEngineId: state.setOcrEngineId,
    setOcrProfileId: state.setOcrProfileId,
  })));
  const [pageScope, setPageScope] = useOcrPageScope(
    documentFingerprint,
    initialPageScope ?? (selectedPageIndexes.length > 0 ? 'selected' : 'all'),
  );

  React.useEffect(() => {
    // When running in a real browser session, prefer local OCR (tesseract-js) over mock test fixtures
    const isTest = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
    if (!isTest && store.engineId === 'mock' && defaultOcrEngineRegistry.getEngine('tesseract-js')) {
      store.setOcrEngineId('tesseract-js');
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const scopedPageIndexes = React.useMemo(() => {
    const maxPageCount = Math.max(1, pageCount);
    const current = Math.max(0, Math.min(currentPageIndex, maxPageCount - 1));

    if (pageScope === 'current') {
      return [current];
    }

    if (pageScope === 'selected') {
      return [...new Set(selectedPageIndexes)]
        .filter((pageIndex) => pageIndex >= 0 && pageIndex < maxPageCount)
        .sort((a, b) => a - b);
    }

    return Array.from({ length: maxPageCount }, (_, pageIndex) => pageIndex);
  }, [
    currentPageIndex,
    pageCount,
    pageScope,
    selectedPageIndexes,
  ]);

  const runWorkflow = useOcrRunWorkflow({
    documentFingerprint,
    pageScope,
    selectedPageIndexes: scopedPageIndexes,
    pageCount,
    pages,
    pdfBytes,
  });

  React.useEffect(() => {
    if (runWorkflow.isRunning || store.sourceFingerprintMismatch) {
      return;
    }
    const fingerprint = runWorkflow.effectiveDocumentFingerprint;
    if (!fingerprint || store.correctedResult?.documentFingerprint !== fingerprint) {
      return;
    }
    if (!doesOcrResultNeedViewportRecovery(store.correctedResult)) {
      return;
    }
    const sessionState = useSessionStore.getState();
    const sessionPdfBytes =
      pdfBytes
      ?? (sessionState.documentKey === fingerprint
        ? (sessionState.originalBytes ?? sessionState.workingBytes)
        : null);
    if (!sessionPdfBytes || sessionPdfBytes.byteLength === 0) {
      return;
    }
    const abortController = new AbortController();
    void recoverStoreOcrViewportsFromMatchingPdf({
      expectedDocumentFingerprint: fingerprint,
      pdfBytes: sessionPdfBytes,
      sourceFingerprintMismatch: store.sourceFingerprintMismatch,
      expectedPageCount: pageCount > 0 ? pageCount : undefined,
      signal: abortController.signal,
    });
    return () => {
      abortController.abort('OCR panel viewport recovery effect superseded.');
    };
  }, [
    pageCount,
    pdfBytes,
    runWorkflow.effectiveDocumentFingerprint,
    runWorkflow.isRunning,
    store.correctedResult,
    store.sourceFingerprintMismatch,
  ]);

  const [writerInsertionQueue, setWriterInsertionQueue] = React.useState<OcrWriterInsertionQueueState>(() =>
    createOcrWriterInsertionQueue(),
  );

  const profiles = React.useMemo(() => listOcrProfiles(), []);
  const engines = React.useMemo(
    () => defaultOcrEngineRegistry.listEngines(),
    [],
  );
  const activeEngineLabel = engines.find((e) => e.id === store.engineId)?.label ?? store.engineId;

  const allDiagnostics: OcrDiagnosticsMessage[] = [
    ...runWorkflow.executionDiagnostics.map((message) => ({
      level: 'info' as const,
      code: 'OCR_EXECUTION',
      message,
    })),
    ...runWorkflow.pipelineMessages.map((message) => ({
      level: 'info' as const,
      code: 'OCR_PIPELINE',
      message,
    })),
  ];

  const engineControlsNode = (
    <OcrEngineControls
      engines={engines}
      profiles={profiles}
      engineId={store.engineId}
      profileId={store.profileId}
      forceOcr={store.forceOcr}
      onEngineChange={(engineId) => store.setOcrEngineId(engineId || 'tesseract-js')}
      onProfileChange={(profileId) => store.setOcrProfileId(profileId)}
      onForceOcrChange={(forceOcr) => store.setForceOcr(forceOcr)}
    />
  );

  const runControlsNode = (
    <OcrRunActions
      running={runWorkflow.isRunning}
      runLabel={runWorkflow.requestedPageIndexes.length===0
        ? 'Select pages to recognize'
        : pageScope==='all' && runWorkflow.requestedPageIndexes.length>1
          ? `Recognize all ${runWorkflow.requestedPageIndexes.length} pages`
          : `Recognize ${describeOcrPages(runWorkflow.requestedPageIndexes)}`}
      runDisabled={!runWorkflow.canRun}
      clearDisabled={!runWorkflow.canClear}
      showClear={runWorkflow.state === 'complete' || runWorkflow.state === 'error'}
      onRun={runWorkflow.runSelectedOcr}
      onClear={runWorkflow.clearOcr}
      onCancel={runWorkflow.cancelActiveOcr}
    />
  );

  const sessionSnapshot = useSessionStore(useShallow((state) => ({
    documentKey: state.documentKey,
    fileName: state.fileName,
    pageGraph: state.pageGraph,
    originalBytes: state.originalBytes,
    workingBytes: state.workingBytes,
  })));

  const resolvedExportPdfBytes = React.useMemo(() => {
    if (store.sourceFingerprintMismatch) {
      return null;
    }
    if (pdfBytes && pdfBytes.byteLength > 0) {
      return pdfBytes;
    }
    if (
      runWorkflow.effectiveDocumentFingerprint
      && sessionSnapshot.documentKey === runWorkflow.effectiveDocumentFingerprint
    ) {
      return sessionSnapshot.originalBytes ?? sessionSnapshot.workingBytes ?? null;
    }
    return null;
  }, [
    pdfBytes,
    runWorkflow.effectiveDocumentFingerprint,
    sessionSnapshot.documentKey,
    sessionSnapshot.originalBytes,
    sessionSnapshot.workingBytes,
    store.sourceFingerprintMismatch,
  ]);

  const currentDocumentRegions = React.useMemo(
    () =>
      store.regions.filter(
        (region) =>
          !runWorkflow.effectiveDocumentFingerprint
          || region.documentFingerprint === runWorkflow.effectiveDocumentFingerprint,
      ),
    [runWorkflow.effectiveDocumentFingerprint, store.regions],
  );

  const hasCurrentResult =
    store.correctedResult?.documentFingerprint === runWorkflow.effectiveDocumentFingerprint;
  const hasCurrentRegions = currentDocumentRegions.length > 0;
  const hasMarkedExportRegions = currentDocumentRegions.some((region) => Boolean(region.exportMark));
  const hasReviewWorkspace =
    hasCurrentResult
    || hasCurrentRegions
    || writerInsertionQueue.candidates.some(
      (candidate) =>
        candidate.element.documentFingerprint === runWorkflow.effectiveDocumentFingerprint,
    );

  const runCoverage = hasCurrentResult ? store.correctedResult?.coverage : undefined;
  const activePages = runWorkflow.activeRequestPageIndexes;
  const completedCount = runCoverage?.outcomes.filter((outcome) =>
    activePages.includes(outcome.pageIndex) && (outcome.status==='completed'||outcome.status==='blank')).length ?? 0;
  const requestedTotal = activePages.length;
  const lastTarget = runCoverage?.requestedPageIndexes.length
    ? describeOcrPages(runCoverage.requestedPageIndexes) : null;
  const activeTarget = activePages.length ? describeOcrPages(activePages) : null;
  const runStatusMessage =
    runWorkflow.state === 'running'
      ? `Recognizing ${activeTarget??'pages'}: ${completedCount}/${requestedTotal} complete…`
      : runWorkflow.state === 'complete'
        ? `OCR complete. ${lastTarget ? `Last run: ${lastTarget}. ` : ''}${store.lowConfidenceWords.length} item${store.lowConfidenceWords.length === 1 ? '' : 's'} need review.`
        : null;

  return (
    <div
      className="space-y-3"
      data-testid="ocr-panel"
      data-peak-live-raster-pages={runWorkflow.telemetry?.peakSimultaneousRasterPages ?? undefined}
      data-peak-live-raster-bytes={runWorkflow.telemetry?.peakSimultaneousRasterBytes ?? undefined}
    >
      {store.admissionNotice && <p role="status" className="rounded border px-2 py-2 text-xs">{store.admissionNotice}</p>}
      <OcrRunSection
        engineLabel={activeEngineLabel}
        pageScopeControls={
          <div className="space-y-2">
            <OcrPageScopeControl
              value={pageScope}
              currentPageIndex={currentPageIndex}
              selectedPageIndexes={selectedPageIndexes}
              pageCount={pageCount}
              disabled={runWorkflow.isRunning}
              onChange={setPageScope}
            />
            {sessionSnapshot.documentKey && sessionSnapshot.documentKey===runWorkflow.effectiveDocumentFingerprint
              && resolvedExportPdfBytes?.byteLength ? <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" disabled={runWorkflow.isRunning}
                  onClick={()=>beginOcrAreaSelection(sessionSnapshot.documentKey!)}>Mark OCR area</Button>
                <span className="text-xs text-slate-600 dark:text-slate-300">Read a rectangle instead of a whole page.</span>
              </div> : null}
          </div>
        }
        engineControls={engineControlsNode}
        pipelineMode={
          <OcrPipelineModePanel
            mode={runWorkflow.pipelineMode}
            disabled={runWorkflow.isRunning}
            onChange={runWorkflow.setPipelineMode}
          />
        }
        executionSettings={
          <OcrExecutionSettingsPanel
            policy={runWorkflow.executionPolicy}
            estimatedMemoryBytes={runWorkflow.estimatedMemoryBytes}
            running={runWorkflow.isRunning}
            onChange={runWorkflow.setExecutionPolicy}
            onCancel={runWorkflow.cancelActiveOcr}
          />
        }
        executionDiagnostics={
          runWorkflow.executionDiagnostics.length > 0 ? (
            <div className="space-y-2">
              {runWorkflow.executionDiagnostics.map((message, index) => (
                <div key={`${message}-${index}`} className="text-xs text-slate-500">
                  {message}
                </div>
              ))}
            </div>
          ) : null
        }
        batchQueue={
          <OcrBatchQueuePanel
            snapshot={runWorkflow.batchSnapshot}
            onCancel={runWorkflow.cancelBatchQueue}
            onRetryFailed={runWorkflow.retryFailedBatches}
          />
        }
        runControls={runControlsNode}
        progress={
          runWorkflow.isRunning ? (
            <OcrProgressPanel
              jobs={store.jobs}
              activeJobId={store.activeJobId}
            />
          ) : undefined
        }
        statusMessage={runStatusMessage}
        errorMessage={runWorkflow.errorMessage}
      />

      {hasReviewWorkspace ? (
        <OcrReviewSection
          resultSummary={
            <OcrReviewWorkspace
              documentFingerprint={runWorkflow.effectiveDocumentFingerprint}
              selectedPages={runWorkflow.selectedPages}
              pages={pages}
              pdfBytes={pdfBytes}
              writerInsertionQueue={writerInsertionQueue}
              onWriterInsertionQueueChange={setWriterInsertionQueue}
              onInsertWriterElements={onInsertWriterElements}
            />
          }
        />
      ) : null}

      {hasCurrentResult || runWorkflow.isRunning || hasMarkedExportRegions ? (
        <OcrExportSection
          structuredExport={
            <OcrStructuredExportPanel
              ocrResult={hasCurrentResult ? store.correctedResult : null}
              documentFingerprint={runWorkflow.effectiveDocumentFingerprint ?? documentFingerprint ?? undefined}
              corrections={store.corrections}
              regions={currentDocumentRegions}
              pageGraph={sessionSnapshot.pageGraph}
              pdfBytes={resolvedExportPdfBytes}
              sourceFingerprintMismatch={store.sourceFingerprintMismatch}
              documentFileName={sessionSnapshot.fileName}
              isRunning={runWorkflow.isRunning}
              coverageSummary={runWorkflow.coverageSummary}
              onRetryIncomplete={runWorkflow.retryIncompletePages}
              onInsertWriterElements={onInsertWriterElements}
            />
          }
          searchablePdfExport={
            hasCurrentResult ? (
              <OcrSearchablePdfExportPanel
                pdfBytes={resolvedExportPdfBytes}
                ocrResult={store.correctedResult}
                isOcrRunning={runWorkflow.isRunning}
                onExported={(result) => {
                  onSearchablePdfExported?.(result.bytes);
                }}
              />
            ) : undefined
          }
        />
      ) : null}

      <details
        className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950"
        data-testid="ocr-advanced-workflow"
      >
        <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
          Advanced and troubleshooting
        </summary>
        <div className="space-y-3 border-t border-slate-100 p-3 dark:border-slate-800">
          <OcrProjectSection
            restorePanel={
              <OcrProjectRestorePanel
                payload={projectPayload || null}
                expectedDocumentFingerprint={runWorkflow.effectiveDocumentFingerprint}
                onWriterInsertionQueueRestored={setWriterInsertionQueue}
              />
            }
          />

          <OcrDiagnosticsSection
            messages={allDiagnostics}
          />
        </div>
      </details>
    </div>
  );
};

export default OcrPanel;
