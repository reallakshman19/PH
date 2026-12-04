import React from 'react';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { useSessionStore } from '@/core/session/store';
import { createOcrWriterInsertionCandidate, createOcrWriterInsertionQueue } from '@/core/ocr/ocrWriterInsertion';
import { createOcrWriterBridgeDiagnosticsSummary, insertOcrWriterQueueIntoWriterV2Store } from '@/core/ocr/ocrWriterBridge';
import { getOcrPdfSourceFromSessionState, createOcrPdfSourceSummary } from '@/core/ocr/ocrPdfSourceBridge';
import type { OcrJobRunnerPageInput } from '@/core/ocr/ocrJobRunner';
import { OcrPanel } from './OcrPanel';
import { OcrSourceSummaryCard } from './OcrSourceSummaryCard';
import { OcrAssistantShell } from './workflow/OcrAssistantShell';
import { OcrHeaderSummary } from './workflow/OcrHeaderSummary';

// Static check markers: ocr-pdf-source-summary, ocr-assistant-shell, ocr-header-summary
// OcrPanel is mounted once only.

export interface OcrPanelWriterConnectedProps {
  documentFingerprint?: string | null;
  selectedPageIndexes?: number[];
  pageCount?: number;
  currentPageIndex?: number;
  pages?: OcrJobRunnerPageInput[];
  pdfBytes?: Uint8Array | null;
  onSearchablePdfExported?: (bytes: Uint8Array) => void;
  onOpenSourceRegions?: () => void;
}

interface OcrConnectedSummary {
  fileName?: string | null;
  documentFingerprint?: string | null;
  hasPdfBytes: boolean;
  bytesSource?: string | null;
  pageCount: number;
  selectedPageCount: number;
}

export const OcrPanelWriterConnected: React.FC<OcrPanelWriterConnectedProps> = (props) => {
  const writerDocumentFingerprint = useWriterV2Store((state) => state.currentDocumentFingerprint);
  const documentKey = useSessionStore((state) => state.documentKey);
  const fileName = useSessionStore((state) => state.fileName);
  const originalBytes = useSessionStore((state) => state.originalBytes);
  const workingBytes = useSessionStore((state) => state.workingBytes);
  const sessionPageCount = useSessionStore((state) => state.pageCount);
  const selectedPages = useSessionStore((state) => state.selectedPages);
  const currentPageNumber = useSessionStore((state) => state.viewState.currentPage);

  const ocrPdfSource = React.useMemo(() => getOcrPdfSourceFromSessionState({
    documentKey,
    fileName,
    originalBytes,
    workingBytes,
    pageCount: sessionPageCount,
    selectedPages,
  }), [documentKey, fileName, originalBytes, workingBytes, sessionPageCount, selectedPages]);

  const sessionSummary = createOcrPdfSourceSummary(ocrPdfSource);
  const [
    lastInsertSummary,
    setLastInsertSummary,
  ] = React.useState<{
    message: string;
    success: boolean;
  } | null>(null);

  const effectiveDocumentFingerprint = props.documentFingerprint ?? ocrPdfSource.documentFingerprint ?? writerDocumentFingerprint ?? 'ocr-writer-document';
  const effectivePdfBytes = props.pdfBytes ?? ocrPdfSource.pdfBytes;
  const effectiveSelectedPageIndexes = props.selectedPageIndexes ?? ocrPdfSource.selectedPageIndexes;
  const effectivePageCount = props.pageCount ?? ocrPdfSource.pageCount ?? 1;
  const effectiveCurrentPageIndex = props.currentPageIndex ?? Math.max(0, currentPageNumber - 1);
  const effectiveHasPdfBytes = Boolean(effectivePdfBytes);
  const effectiveSelectedPageCount = effectiveSelectedPageIndexes.length;
  const isDefaultSinglePageTrack =
    effectivePageCount > 1
    && effectiveSelectedPageIndexes.length === 1
    && effectiveSelectedPageIndexes[0] === effectiveCurrentPageIndex;
  const initialPageScope = isDefaultSinglePageTrack
    ? 'all'
    : (effectiveSelectedPageIndexes.length > 0 ? 'selected' : 'all');

  const headerSummary: OcrConnectedSummary = {
    fileName: sessionSummary.fileName,
    documentFingerprint: effectiveDocumentFingerprint,
    hasPdfBytes: effectiveHasPdfBytes,
    bytesSource: props.pdfBytes ? 'direct input' : sessionSummary.bytesSource,
    pageCount: effectivePageCount,
    selectedPageCount: effectiveSelectedPageCount,
  };

  const insertIntoWriter = React.useCallback(
    async (
      elements: WriterElementV2[],
    ) => {
      const queue =
        createOcrWriterInsertionQueue(
          elements.map((element) =>
            createOcrWriterInsertionCandidate({
              source: 'ocrRegion',
              element,
            }),
          ),
        );
      const result =
        await insertOcrWriterQueueIntoWriterV2Store({
          queue,
          documentFingerprint:
            effectiveDocumentFingerprint,
          selectAll: true,
        });
      const diagnostics =
        createOcrWriterBridgeDiagnosticsSummary(
          result.diagnostics,
        );
      const prefix = result.commandApplied
        ? `Inserted ${result.insertedElements.length}`
        : 'Inserted 0';
      const failure = result.failureReason
        ? ` Failure: ${result.failureReason}`
        : '';

      setLastInsertSummary({
        message:
          `${prefix} Writer element(s). Diagnostics: ${diagnostics.errors} error(s), ${diagnostics.warnings} warning(s).${failure}`,
        success: result.commandApplied,
      });

      if (!result.commandApplied) {
        throw new Error(
          result.failureReason
          ?? 'OCR Writer insertion was not committed.',
        );
      }
    },
    [effectiveDocumentFingerprint],
  );

  const sourceWarnings = props.pdfBytes
    ? []
    : ocrPdfSource.diagnostics.filter((diagnostic) => diagnostic.level !== 'info');

  return (
    <div data-testid="ocr-panel-writer-connected" className="h-full">
      <OcrAssistantShell
        header={<OcrHeaderSummary fileName={headerSummary.fileName} documentFingerprint={headerSummary.documentFingerprint} hasPdfBytes={headerSummary.hasPdfBytes} bytesSource={headerSummary.bytesSource} pageCount={headerSummary.pageCount} selectedPageCount={headerSummary.selectedPageCount} />}
        writerStatus={
          lastInsertSummary
            ? (
                <WriterStatus
                  message={
                    lastInsertSummary.message
                  }
                  success={
                    lastInsertSummary.success
                  }
                />
              )
            : null
        }
        main={<OcrPanel documentFingerprint={effectiveDocumentFingerprint} selectedPageIndexes={effectiveSelectedPageIndexes} initialPageScope={initialPageScope} pageCount={effectivePageCount} currentPageIndex={effectiveCurrentPageIndex} pages={props.pages} pdfBytes={effectivePdfBytes} onSearchablePdfExported={props.onSearchablePdfExported} onOpenSourceRegions={props.onOpenSourceRegions} onInsertWriterElements={insertIntoWriter} />}
        sourceDefaultOpen={!headerSummary.hasPdfBytes || sourceWarnings.length > 0}
        sourceDetails={<SourceDetails summary={headerSummary} warnings={sourceWarnings.map((item) => item.message)} />}
      />
    </div>
  );
};

function WriterStatus({
  message,
  success,
}: {
  message: string;
  success: boolean;
}) {
  return (
    <div
      className={
        success
          ? 'rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 shadow-sm dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
          : 'rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 shadow-sm dark:border-red-900 dark:bg-red-950/40 dark:text-red-200'
      }
      data-testid="ocr-writer-connected-summary"
      data-status={
        success ? 'success' : 'error'
      }
    >
      <span className="font-semibold">
        {success
          ? 'Writer updated. '
          : 'Writer update failed. '}
      </span>
      {message}
    </div>
  );
}

function SourceDetails({ summary, warnings }: { summary: OcrConnectedSummary; warnings: string[] }) {
  return <section data-testid="ocr-connected-source" className="space-y-2"><OcrSourceSummaryCard fileName={summary.fileName} documentFingerprint={summary.documentFingerprint} hasPdfBytes={summary.hasPdfBytes} bytesSource={summary.bytesSource} pageCount={summary.pageCount} selectedPageCount={summary.selectedPageCount} />{warnings.length > 0 ? <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" data-testid="ocr-pdf-source-warning">{warnings.join(' ')}</div> : null}</section>;
}


export default OcrPanelWriterConnected;
