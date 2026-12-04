import React from 'react';
import { Button } from '@/components/ui/Button';
import type { PaddlePagePreviewResult } from '@/core/ocr/paddle-page-preview/paddlePagePreview';
import type { PdfRect } from '@/core/writer-v2/types';

export type PaddlePagePreviewPanelProps = {
  documentFingerprint: string;
  pageIndex: number;
  region?: { id: string; bbox: PdfRect };
  disabled?: boolean;
  isSourceCurrent?: () => boolean;
} & (
  | { pdfBytes: Uint8Array; loadPdfBytes?: never }
  | { pdfBytes?: never; loadPdfBytes: (signal: AbortSignal) => Promise<Uint8Array> }
);

type PreviewState = { source: symbol } & (
  | { kind: 'running' | 'canceled' }
  | { kind: 'error'; message: string }
  | { kind: 'complete'; result: PaddlePagePreviewResult }
);

export function PaddlePagePreviewPanel({
  documentFingerprint,
  pageIndex,
  pdfBytes,
  loadPdfBytes,
  region,
  disabled = false,
  isSourceCurrent,
}: PaddlePagePreviewPanelProps) {
  const source = React.useMemo(() => ({
    key: Symbol(),
    input: { documentFingerprint, pageIndex, ...(region && { region: { ...region.bbox } }) },
    loadPdfBytes,
    pdfBytes,
    disabled,
  }), [documentFingerprint, pageIndex, pdfBytes, loadPdfBytes, region, disabled]);
  const [state, setState] = React.useState<PreviewState | null>(null);
  const active = React.useRef<AbortController | null>(null);
  const preview = state?.source === source.key ? state : null;

  const abortActive = React.useCallback(() => {
    const controller = active.current;
    active.current = null;
    controller?.abort();
  }, []);

  React.useLayoutEffect(() => abortActive, [source, abortActive]);

  const runPreview = async () => {
    if (source.disabled || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setState({ source: source.key, kind: 'running' });

    try {
      if (isSourceCurrent?.() === false) throw new Error('The source PDF changed.');
      const { runPaddlePagePreview } = await import('@/core/ocr/paddle-page-preview/paddlePagePreview');
      controller.signal.throwIfAborted();
      const bytes = source.pdfBytes ?? await source.loadPdfBytes?.(controller.signal);
      controller.signal.throwIfAborted();
      if (!bytes?.byteLength) throw new Error('The original PDF bytes are unavailable.');
      const result = await runPaddlePagePreview({ ...source.input, pdfBytes: bytes, signal: controller.signal });
      if (active.current !== controller || controller.signal.aborted) return;
      if (isSourceCurrent?.() === false) throw new Error('The source PDF changed before the comparison finished.');
      if (result.pageIndex !== source.input.pageIndex) {
        throw new Error('The preview returned a different page.');
      }
      setState({ source: source.key, kind: 'complete', result });
    } catch (error) {
      if (active.current === controller && !controller.signal.aborted) {
        const message = error instanceof Error && error.message ? error.message : 'Try again.';
        setState({ source: source.key, kind: 'error', message });
      }
    } finally {
      if (active.current === controller) active.current = null;
    }
  };

  const result = preview?.kind === 'complete' ? preview.result : null;
  const resultText = result?.lines.join('\n');
  const targetLabel = region ? 'area' : `page ${pageIndex + 1}`;
  const noTextLocation = result?.inputScope === 'image-regions' ? 'in the scanned image regions'
    : region ? 'in this area' : 'on this page';

  return (
    <section
      aria-label="PaddleOCR text comparison"
      className="space-y-2 rounded border border-slate-200 p-3 text-xs dark:border-slate-800"
    >
      <h4 className="font-semibold">PaddleOCR text comparison</h4>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled || preview?.kind === 'running'}
          onClick={() => void runPreview()}
        >
          Compare {targetLabel} with PaddleOCR
        </Button>
        {preview?.kind === 'running' && (
          <Button type="button" size="sm" variant="secondary" onClick={() => {
            abortActive();
            setState({ source: source.key, kind: 'canceled' });
          }}>
            Cancel PaddleOCR preview
          </Button>
        )}
      </div>
      {preview?.kind === 'running' && <p role="status">Reading {targetLabel} with PaddleOCR…</p>}
      {preview?.kind === 'canceled' && <p role="status">PaddleOCR preview canceled.</p>}
      {preview?.kind === 'error' && <p role="alert">PaddleOCR preview failed. {preview.message}</p>}
      {result?.status === 'partial' && <p role="status">PaddleOCR returned a partial result.</p>}
      {result?.status === 'no-text-detected' && <p role="status">PaddleOCR detected no text {noTextLocation}.</p>}
      {result && (
        <p className="text-slate-600 dark:text-slate-400">
          {result.inputScope === 'image-regions' ? 'Scanned image regions only' : 'Original pixels'}
          {' · '}{result.rasterWidth} × {result.rasterHeight} px · Review only
        </p>
      )}
      {resultText && (
        <pre
          aria-label="PaddleOCR recognized text"
          className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-2 dark:bg-slate-900"
        >
          {resultText}
        </pre>
      )}
    </section>
  );
}
