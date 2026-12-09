import React from 'react';
import {
  FileText,
  Download,
  Copy,
  Check,
  Send,
  RotateCcw,
  Archive,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { downloadBlob } from '@/core/document/download';
import type { PageGraph, PageNode } from '@/core/pages/types';
import type { OcrCorrection } from '@/core/ocr/ocrCorrections';
import type { OcrRegion } from '@/core/ocr/ocrRegionModel';
import type { OcrDocumentResult } from '@/core/ocr/types';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import {
  resolveEffectiveOcrCoverage,
  type EffectiveOcrCoverageSummary,
} from '@/core/ocr/ocrCoverage';
import {
  createOcrWriterInsertionCandidate,
  createOcrWriterInsertionQueue,
} from '@/core/ocr/ocrWriterInsertion';
import {
  insertOcrWriterQueueIntoWriterV2Store,
} from '@/core/ocr/ocrWriterBridge';
import {
  exportOcrToMarkdown,
  exportOcrToJson,
  exportOcrToPlainText,
  projectOcrToMarkdownDocument,
} from '@/core/ocr/export/ocrStructuredDocumentExporter';
import {
  exportOcrMarkdownZip,
  OcrMarkdownZipExportError,
  type ExportOcrMarkdownZipInput,
  type OcrMarkdownZipExportResult,
} from '@/core/ocr/export/ocrMarkdownZipExport';
import { convertOcrDocumentToWriterElements } from '@/core/ocr/ocrDocumentToWriterV2';

export type OcrStructuredExportFormat = 'markdown' | 'text' | 'json';

export interface OcrStructuredExportPanelProps {
  ocrResult: OcrDocumentResult | null;
  documentFingerprint?: string;
  corrections?: OcrCorrection[];
  regions?: OcrRegion[];
  pageGraph?: PageGraph<PageNode> | null;
  pdfBytes?: Uint8Array | null;
  sourceFingerprintMismatch?: boolean;
  documentFileName?: string | null;
  isRunning?: boolean;
  coverageSummary?: EffectiveOcrCoverageSummary;
  onRetryIncomplete?: () => void | Promise<void>;
  onInsertWriterElements?: (elements: WriterElementV2[]) => void | Promise<void>;
  onZipExported?: (result: OcrMarkdownZipExportResult) => void;
  onZipCropRasterize?: ExportOcrMarkdownZipInput['rasterizeCrop'];
}

export const OcrStructuredExportPanel: React.FC<OcrStructuredExportPanelProps> = ({
  ocrResult,
  documentFingerprint,
  corrections,
  regions,
  pageGraph = null,
  pdfBytes = null,
  sourceFingerprintMismatch = false,
  documentFileName = null,
  isRunning = false,
  coverageSummary,
  onRetryIncomplete,
  onInsertWriterElements,
  onZipExported,
  onZipCropRasterize,
}) => {
  const [format, setFormat] = React.useState<OcrStructuredExportFormat>('markdown');
  const [copied, setCopied] = React.useState(false);
  const [docxExporting,setDocxExporting]=React.useState(false);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const exportSourceKey = React.useMemo(
    () =>
      `${documentFingerprint ?? ''}|${String(sourceFingerprintMismatch)}|${String(pdfBytes?.byteLength ?? 0)}|${String(regions?.length ?? 0)}|${ocrResult?.createdAt ?? ''}`,
    [documentFingerprint, ocrResult?.createdAt, pdfBytes?.byteLength, regions?.length, sourceFingerprintMismatch],
  );
  const [zipErrorState, setZipErrorState] = React.useState<{
    key: string;
    message: string;
  } | null>(null);
  const zipError = zipErrorState?.key === exportSourceKey ? zipErrorState.message : null;
  const [zipExporting, setZipExporting] = React.useState(false);
  const [zipProgressText, setZipProgressText] = React.useState<string | null>(null);
  const [zipStats, setZipStats] = React.useState<{
    sizeBytes: number;
    cropCount: number;
    peakLiveCropCount: number;
    peakLiveCropBytes: number;
    elapsedMs: number;
  } | null>(null);
  const zipAbortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => {
    zipAbortRef.current?.abort();
  }, []);

  const effectiveCoverage = React.useMemo(
    () => coverageSummary ?? resolveEffectiveOcrCoverage(ocrResult, { isRunning }),
    [coverageSummary, isRunning, ocrResult],
  );

  const hasMarkedRegions = React.useMemo(
    () => Boolean(regions?.some((r) => Boolean(r.exportMark))),
    [regions],
  );

  const hasOcrContent = Boolean(
    ocrResult
    && ((ocrResult.pages?.length ?? 0) > 0 || (ocrResult.coverage?.outcomes.length ?? 0) > 0),
  );

  const hasRenderableSource = hasOcrContent || (!ocrResult && hasMarkedRegions);

  const effectiveDocForExport = React.useMemo<OcrDocumentResult | null>(() => {
    if (ocrResult) return ocrResult;
    if (!hasMarkedRegions) return null;
    return {
      documentFingerprint: documentFingerprint ?? '',
      createdAt: new Date(0).toISOString(),
      engineId: 'tesseract-js',
      profileId: 'balanced',
      diagnostics: [],
      pages: [],
    };
  }, [documentFingerprint, hasMarkedRegions, ocrResult]);

  const markdownProjection = React.useMemo(() => {
    if (!effectiveDocForExport || !hasRenderableSource) {
      return null;
    }
    return projectOcrToMarkdownDocument(effectiveDocForExport, {
      assetMode: 'standalone',
      corrections,
      regions,
      pageGraph,
    });
  }, [corrections, effectiveDocForExport, hasRenderableSource, pageGraph, regions]);

  const previewContent = React.useMemo(() => {
    if (!effectiveDocForExport || !hasRenderableSource) {
      return '';
    }

    switch (format) {
      case 'markdown':
        return markdownProjection?.markdown
          ?? exportOcrToMarkdown(effectiveDocForExport, {
            corrections,
            regions,
            pageGraph,
            assetMode: 'standalone',
          });
      case 'json':
        return exportOcrToJson(effectiveDocForExport, { pretty: true, corrections });
      case 'text':
        return exportOcrToPlainText(effectiveDocForExport);
      default:
        return '';
    }
  }, [
    corrections,
    effectiveDocForExport,
    format,
    hasRenderableSource,
    markdownProjection,
    pageGraph,
    regions,
  ]);

  const handleCopy = async () => {
    if (!previewContent || isRunning) return;

    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(previewContent);
        setCopied(true);
        setStatusMessage('Content copied to clipboard.');
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      setStatusMessage('Failed to copy to clipboard.');
    }
  };

  const canDownload =
    !isRunning
    && previewContent.length > 0
    && (ocrResult ? effectiveCoverage.downloadMode !== 'disabled' : hasMarkedRegions);

  const canDownloadZip =
    !isRunning
    && !zipExporting
    && Boolean(effectiveDocForExport)
    && (ocrResult
      ? effectiveCoverage.downloadMode !== 'disabled'
        && ((markdownProjection?.markdown.length ?? 0) > 0 || (markdownProjection?.zipCrops.length ?? 0) > 0)
      : hasMarkedRegions);

  const handleDownload = () => {
    if (!canDownload) return;

    const mimeTypes: Record<OcrStructuredExportFormat, string> = {
      markdown: 'text/markdown;charset=utf-8',
      text: 'text/plain;charset=utf-8',
      json: 'application/json;charset=utf-8',
    };

    const extensions: Record<OcrStructuredExportFormat, string> = {
      markdown: 'md',
      text: 'txt',
      json: 'json',
    };

    const blob = new Blob([previewContent], { type: mimeTypes[format] });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ocr-document-export.${extensions[format]}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    setStatusMessage(`Downloaded ${extensions[format].toUpperCase()} file.`);
  };

  const handleDocxDownload=async()=>{
    if(!ocrResult||docxExporting)return;
    setDocxExporting(true);
    try{
      const {exportOcrDocumentDocx}=await import('@/core/ocr/export/exportOcrDocumentDocx');
      const title=(documentFileName??'document').replace(/\.pdf$/i,'');
      const result=await exportOcrDocumentDocx(ocrResult,title);
      const bytes=result.bytes.slice();
      downloadBlob(new Blob([bytes],{type:result.mimeType}),title+(effectiveCoverage.downloadMode==='partial'?'-partial':'')+'.docx');
      setStatusMessage('Downloaded Word document ('+result.sourcePageCount+' source pages). '+[...result.warnings,...result.diagnostics.filter(d=>d.level!=='info').map(d=>d.message)].join(' '));
    }catch(error){setStatusMessage('Word export failed: '+String(error));}
    finally{setDocxExporting(false);}
  };

  const handleCancelZip = () => {
    zipAbortRef.current?.abort();
  };

  const handleDownloadZip = async () => {
    if (!canDownloadZip) return;

    zipAbortRef.current?.abort();
    const abortController = new AbortController();
    zipAbortRef.current = abortController;
    setZipErrorState(null);
    setZipExporting(true);
    setZipProgressText('Preparing Markdown ZIP...');

    try {
      const result = await exportOcrMarkdownZip({
        ocrResult,
        regions,
        corrections,
        pageGraph,
        pdfBytes,
        sourceFingerprintMismatch,
        fileBaseName: documentFileName ?? documentFingerprint ?? 'ocr-document-export',
        isRunning,
        signal: abortController.signal,
        rasterizeCrop: onZipCropRasterize,
        onProgress: (progress) => {
          if (progress.totalCrops > 0) {
            setZipProgressText(
              `Extracting source crops (${progress.completedCrops}/${progress.totalCrops})...`,
            );
          } else {
            setZipProgressText('Packaging Markdown ZIP...');
          }
        },
      });

      if (abortController.signal.aborted) {
        return;
      }

      downloadBlob(result.blob, result.fileName);
      setZipStats({
        sizeBytes: result.zipSizeBytes,
        cropCount: result.cropCount,
        peakLiveCropCount: result.peakLiveCropCount,
        peakLiveCropBytes: result.peakLiveCropBytes,
        elapsedMs: result.elapsedMs,
      });
      setStatusMessage(
        result.cropCount > 0
          ? `Downloaded Markdown ZIP (${result.cropCount} crop(s), ${(result.zipSizeBytes / 1024).toFixed(1)} KB).`
          : `Downloaded Markdown ZIP (${(result.zipSizeBytes / 1024).toFixed(1)} KB).`,
      );
      onZipExported?.(result);
    } catch (err) {
      if (err instanceof OcrMarkdownZipExportError && err.code === 'ABORTED') {
        setStatusMessage('Markdown ZIP export cancelled. Standalone Markdown remains available.');
      } else {
        const message =
          err instanceof Error
            ? err.message
            : 'Markdown ZIP export failed. Standalone .md download remains available.';
        setZipErrorState({ key: exportSourceKey, message });
      }
    } finally {
      if (zipAbortRef.current === abortController) {
        zipAbortRef.current = null;
      }
      setZipExporting(false);
      setZipProgressText(null);
    }
  };

  const handleSendToWriter = async () => {
    if (!ocrResult) return;

    const conversion = convertOcrDocumentToWriterElements(ocrResult, {
      documentFingerprint,
    });

    if (conversion.elements.length === 0) {
      setStatusMessage('No OCR content available to insert into Writer V2.');
      return;
    }

    if (onInsertWriterElements) {
      await onInsertWriterElements(conversion.elements);
    } else {
      const queue = createOcrWriterInsertionQueue(
        conversion.elements.map((element) =>
          createOcrWriterInsertionCandidate({
            source: 'ocrRegion',
            element,
          }),
        ),
      );
      await insertOcrWriterQueueIntoWriterV2Store({
        queue,
        documentFingerprint: documentFingerprint || ocrResult.documentFingerprint || 'ocr-doc',
        selectAll: true,
      });
    }

    setStatusMessage(
      `Sent ${conversion.convertedBlockCount} element(s) (${conversion.textCount} text, ${conversion.tableCount} table) to Writer V2.`,
    );
  };

  if (!isRunning && !hasRenderableSource) {
    return (
      <div
        className="rounded-lg border border-dashed border-slate-300 p-3 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400"
        data-testid="ocr-structured-export-panel-empty"
      >
        No OCR document available for structured export.
      </div>
    );
  }

  const lineCount = previewContent ? previewContent.split('\n').length : 0;
  const completedCount =
    effectiveCoverage.counts.completed + effectiveCoverage.counts.blank;
  const requestedCount =
    effectiveCoverage.counts.requested || ocrResult?.pages.length || 0;
  const isPartialCoverage =
    effectiveCoverage.downloadMode === 'partial'
    || (isRunning && effectiveCoverage.hasUsableOutput);
  const downloadButtonLabel =
    format === 'markdown'
      ? (isPartialCoverage ? 'Download partial Markdown' : 'Download Markdown')
      : `Download ${isPartialCoverage ? 'partial ' : ''}${format.toUpperCase()}`;
  const downloadZipButtonLabel = isPartialCoverage
    ? 'Download partial Markdown ZIP'
    : 'Download Markdown ZIP';
  const showCoverageBanner =
    isRunning
    || effectiveCoverage.hasCoverageMetadata
    || effectiveCoverage.downloadMode === 'partial'
    || effectiveCoverage.incompletePageIndexes.length > 0;

  return (
    <div
      className="space-y-3 rounded-lg border border-slate-200 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900"
      data-testid="ocr-structured-export-panel"
      data-verified-equations={String(markdownProjection?.stats.verifiedEquations ?? 0)}
      data-unresolved-regions={String(markdownProjection?.zipCrops.length ?? 0)}
      data-zip-exporting={String(zipExporting)}
      data-zip-crop-count={zipStats ? String(zipStats.cropCount) : undefined}
      data-zip-size-bytes={zipStats ? String(zipStats.sizeBytes) : undefined}
      data-zip-peak-live-crops={zipStats ? String(zipStats.peakLiveCropCount) : undefined}
      data-zip-elapsed-ms={zipStats ? String(Math.round(zipStats.elapsedMs)) : undefined}
    >
      <div className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
        <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
          <FileText className="h-4 w-4 text-emerald-600" />
          <span>Export text or send to Writer</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            data-testid="ocr-export-coverage-count"
          >
            {completedCount}/{requestedCount} requested
          </span>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {lineCount} lines
          </span>
        </div>
      </div>

      {effectiveDocForExport?.pages.some((page) => page.unlocatedText?.length) ? (
        <details className="rounded border border-slate-200 px-2.5 py-2 dark:border-slate-800">
          <summary>Unlocated OCR text</summary>
          <p>These fragments have no measured position. Review or export them as text; they cannot be placed on the PDF automatically.</p>
          {effectiveDocForExport.pages.filter((page) => page.unlocatedText?.length).map((page) => (
            <div key={page.pageId ?? page.pageIndex}>
              <strong>Page {page.pageNumber}</strong>
              <pre className="max-h-28 overflow-auto whitespace-pre-wrap">{page.unlocatedText?.join('\n')}</pre>
            </div>
          ))}
        </details>
      ) : null}

      {showCoverageBanner ? (
        <div
          className={[
            'rounded border px-2.5 py-2 text-[11px]',
            isRunning
              ? 'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200'
              : effectiveCoverage.downloadMode === 'complete'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'
                : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200',
          ].join(' ')}
          data-testid="ocr-export-coverage-status"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {isRunning
                ? `Processing OCR: ${completedCount}/${requestedCount} page(s) completed.`
                : effectiveCoverage.downloadMode === 'complete'
                  ? `OCR finished for all requested pages (${completedCount}/${requestedCount}).`
                  : effectiveCoverage.hasUsableOutput
                    ? `Partial OCR results (${completedCount}/${requestedCount} requested pages ready).`
                    : `No usable OCR text produced (${completedCount}/${requestedCount} page(s)).`}
            </span>
            {!isRunning && effectiveCoverage.incompletePageIndexes.length > 0 && onRetryIncomplete ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void onRetryIncomplete()}
                className="flex items-center gap-1"
                data-testid="ocr-export-retry-incomplete-btn"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Retry incomplete ({effectiveCoverage.incompletePageIndexes.length})</span>
              </Button>
            ) : null}
          </div>

          {!isRunning && effectiveCoverage.affectedPageNumbers.length > 0 ? (
            <div className="mt-1 font-medium" data-testid="ocr-export-incomplete-pages">
              Incomplete page(s): {effectiveCoverage.affectedPageNumbers.join(', ')}
            </div>
          ) : null}

          {!isRunning && !effectiveCoverage.verified ? (
            <div className="mt-1" data-testid="ocr-export-unverified-notice">
              {effectiveCoverage.verificationReason === 'legacy-predates-coverage'
                ? 'Restored project predates per-page OCR coverage verification.'
                : 'Document page order or page set changed since OCR ran.'}
            </div>
          ) : null}
        </div>
      ) : null}

      <p className="text-slate-500 dark:text-slate-400">
        Exports OCR results, not the PDF pages. Unprocessed pages do not contribute text.
        Markdown can also include regions explicitly marked for export.
      </p>

      {/* Format Selector Tabs */}
      <div className="flex gap-1 rounded bg-slate-100 p-1 dark:bg-slate-800">
        <button
          type="button"
          onClick={() => setFormat('markdown')}
          className={`flex-1 rounded py-1 text-center font-medium transition-colors ${
            format === 'markdown'
              ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-slate-50'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
          }`}
          data-testid="ocr-export-tab-markdown"
        >
          Markdown (.md)
        </button>
        <button
          type="button"
          onClick={() => setFormat('text')}
          className={`flex-1 rounded py-1 text-center font-medium transition-colors ${
            format === 'text'
              ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-slate-50'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
          }`}
          data-testid="ocr-export-tab-text"
        >
          Plain Text (.txt)
        </button>
        <button
          type="button"
          onClick={() => setFormat('json')}
          className={`flex-1 rounded py-1 text-center font-medium transition-colors ${
            format === 'json'
              ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-slate-50'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
          }`}
          data-testid="ocr-export-tab-json"
        >
          JSON AST (.json)
        </button>
      </div>

      {/* Live Content Preview */}
      <div className="relative">
        <pre
          className="max-h-48 overflow-y-auto rounded border border-slate-200 bg-slate-50 p-2 font-mono text-[11px] text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200"
          data-testid="ocr-export-preview"
        >
          {previewContent}
        </pre>
      </div>

      {/* Action Strip */}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button
          variant="secondary"
          size="sm"
          disabled={isRunning || !previewContent}
          onClick={() => void handleCopy()}
          className="flex items-center gap-1.5"
          data-testid="ocr-export-copy-btn"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          disabled={!canDownload}
          onClick={handleDownload}
          className="flex items-center gap-1.5"
          data-testid="ocr-export-download-btn"
        >
          <Download className="h-3.5 w-3.5 text-sky-600" />
          <span>{downloadButtonLabel}</span>
        </Button>

        <Button
          variant="secondary"
          size="sm"
          disabled={!canDownloadZip}
          onClick={() => void handleDownloadZip()}
          className="flex items-center gap-1.5"
          data-testid="ocr-export-download-zip-btn"
        >
          <Archive className="h-3.5 w-3.5 text-amber-600" />
          <span>{zipExporting ? (zipProgressText ?? 'Building Markdown ZIP...') : downloadZipButtonLabel}</span>
        </Button>

        <Button variant="secondary" size="sm" disabled={isRunning||docxExporting||!ocrResult||effectiveCoverage.downloadMode==='disabled'} onClick={()=>void handleDocxDownload()} data-testid="ocr-export-docx-btn">
          <Download className="h-3.5 w-3.5 mr-1" />{docxExporting?'Building Word...':'Download '+(effectiveCoverage.downloadMode==='partial'?'partial ':'')+'DOCX'}
        </Button>

        {zipExporting ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleCancelZip}
            className="flex items-center gap-1 text-red-700 dark:text-red-300"
            data-testid="ocr-export-cancel-zip-btn"
          >
            <X className="h-3.5 w-3.5" />
            <span>Cancel ZIP</span>
          </Button>
        ) : null}

        <Button
          variant="primary"
          size="sm"
          disabled={isRunning || !ocrResult || effectiveCoverage.counts.usable === 0}
          onClick={() => void handleSendToWriter()}
          className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white"
          data-testid="ocr-export-send-writer-btn"
        >
          <Send className="h-3.5 w-3.5" />
          <span>Send Document to Writer V2</span>
        </Button>
      </div>

      {zipError && (
        <div
          className="rounded border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
          role="alert"
          data-testid="ocr-export-zip-error"
        >
          {zipError}
        </div>
      )}

      {/* Feedback status */}
      {statusMessage && (
        <div
          className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400"
          data-testid="ocr-export-status-message"
        >
          {statusMessage}
        </div>
      )}
    </div>
  );
};
