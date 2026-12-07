import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { OcrStructuredExportPanel } from '../OcrStructuredExportPanel';
import { applyOcrCorrectionsToDocument, createOcrCorrection } from '@/core/ocr/ocrCorrections';
import { createOcrRegion } from '@/core/ocr/ocrRegionModel';
import type { OcrDocumentResult } from '@/core/ocr/types';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';

const VALID_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);

describe('OcrStructuredExportPanel', () => {
  const sampleResult: OcrDocumentResult = {
    documentFingerprint: 'test-fingerprint-123',
    createdAt: '2026-11-23T00:00:00.000Z',
    engineId: 'tesseract.js',
    profileId: 'default',
    diagnostics: [],
    pages: [
      {
        status: 'complete',
        pageIndex: 0,
        pageNumber: 1,
        blocks: [
          {
            id: 'h1',
            type: 'heading',
            text: 'Quarterly Financial Summary',
            rect: { x: 50, y: 50, width: 400, height: 30 },
          },
          {
            id: 'p1',
            type: 'paragraph',
            text: 'Net revenue increased by 14% year over year.',
            rect: { x: 50, y: 90, width: 400, height: 30 },
          },
        ],
      },
    ],
  };

  beforeEach(() => {
    useWriterV2Store.setState({
      elements: [],
      selectedIds: [],
    });
    vi.clearAllMocks();
  });

  it('renders empty state when no OCR result is provided', () => {
    render(<OcrStructuredExportPanel ocrResult={null} />);
    expect(screen.getByTestId('ocr-structured-export-panel-empty')).toBeTruthy();
  });

  it('renders export panel and switches format tabs', () => {
    render(<OcrStructuredExportPanel ocrResult={sampleResult} />);

    expect(screen.getByTestId('ocr-structured-export-panel')).toBeTruthy();
    const preview = screen.getByTestId('ocr-export-preview');

    // Default tab is markdown
    expect(preview.textContent).toContain('Quarterly Financial Summary');

    // Switch to Plain Text
    fireEvent.click(screen.getByTestId('ocr-export-tab-text'));
    expect(screen.getByTestId('ocr-export-tab-text')).toBeTruthy();

    // Switch to JSON AST
    fireEvent.click(screen.getByTestId('ocr-export-tab-json'));
    expect(preview.textContent).toContain('"schemaVersion": "pdfhub-ocr-ast-v1"');
  });

  it('makes an unlocated-only result reviewable and downloadable as partial text', () => {
    const result: OcrDocumentResult = {
      ...sampleResult, pages: [{ ...sampleResult.pages[0], status: 'partial', blocks: [],
        unlocatedText: ['CHECK OUTLET'], words: [], lines: [] }],
    };
    render(<OcrStructuredExportPanel ocrResult={result} />);
    const review = screen.getByText('Unlocated OCR text', { exact: true }).closest('details')!;
    expect(review.textContent).toContain('CHECK OUTLET');
    expect(review.textContent).toContain('cannot be placed');
    expect(screen.getByTestId('ocr-export-download-btn')).toBeEnabled();
    expect(screen.getByTestId('ocr-export-preview').textContent).toContain('CHECK OUTLET');
  });

  it('handles copy to clipboard', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        writeText: writeTextMock,
      },
    });

    render(<OcrStructuredExportPanel ocrResult={sampleResult} />);

    fireEvent.click(screen.getByTestId('ocr-export-copy-btn'));

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalled();
      expect(screen.getByTestId('ocr-export-status-message')).toHaveTextContent('copied to clipboard');
    });
  });

  it('triggers browser file download on Download button click', () => {
    const createObjectURLMock = vi.fn().mockReturnValue('blob:mock-url');
    const revokeObjectURLMock = vi.fn();
    global.URL.createObjectURL = createObjectURLMock;
    global.URL.revokeObjectURL = revokeObjectURLMock;

    render(<OcrStructuredExportPanel ocrResult={sampleResult} />);

    fireEvent.click(screen.getByTestId('ocr-export-download-btn'));

    expect(createObjectURLMock).toHaveBeenCalled();
    expect(screen.getByTestId('ocr-export-status-message')).toHaveTextContent('Downloaded MD file');
  });

  it('sends document to Writer V2 store or custom callback', async () => {
    const onInsertMock = vi.fn().mockResolvedValue(undefined);

    render(
      <OcrStructuredExportPanel
        ocrResult={sampleResult}
        documentFingerprint="test-fingerprint-123"
        onInsertWriterElements={onInsertMock}
      />,
    );

    fireEvent.click(screen.getByTestId('ocr-export-send-writer-btn'));

    await waitFor(() => {
      expect(onInsertMock).toHaveBeenCalled();
      const insertedElements = onInsertMock.mock.calls[0][0];
      expect(insertedElements).toHaveLength(2);
      expect(insertedElements[0].plainText).toBe('Quarterly Financial Summary');
      expect(screen.getByTestId('ocr-export-status-message')).toHaveTextContent('Sent 2 element(s)');
    });
  });

  it('gates download while running and labels partial Markdown with retry action on failure', () => {
    const partialResult: OcrDocumentResult = {
      ...sampleResult,
      coverage: {
        schemaVersion: 1,
        documentFingerprint: 'test-fp',
        scope: 'all',
        requestedPageIndexes: [0, 1],
        verified: true,
        outcomes: [
          { pageIndex: 0, pageNumber: 1, status: 'completed', sourceKind: 'ocr', usableOutput: true },
          { pageIndex: 1, pageNumber: 2, status: 'failed', sourceKind: 'none', usableOutput: false, errorMessage: 'Timeout' },
        ],
        counts: {
          requested: 2,
          completed: 1,
          blank: 0,
          failed: 1,
          timedOut: 0,
          cancelled: 0,
          pending: 0,
          incomplete: 1,
          usable: 1,
        },
        terminalState: 'partial',
      },
    };

    const onRetry = vi.fn();
    const { rerender } = render(
      <OcrStructuredExportPanel
        ocrResult={partialResult}
        isRunning
        onRetryIncomplete={onRetry}
      />,
    );

    expect(screen.getByTestId('ocr-export-download-btn')).toBeDisabled();
    expect(screen.getByTestId('ocr-export-coverage-count')).toHaveTextContent('1/2 requested');

    rerender(
      <OcrStructuredExportPanel
        ocrResult={partialResult}
        isRunning={false}
        onRetryIncomplete={onRetry}
      />,
    );

    const downloadBtn = screen.getByTestId('ocr-export-download-btn');
    expect(downloadBtn).toBeEnabled();
    expect(downloadBtn).toHaveTextContent('Download partial Markdown');
    expect(screen.getByTestId('ocr-export-incomplete-pages')).toHaveTextContent('Incomplete page(s): 2');

    fireEvent.click(screen.getByTestId('ocr-export-retry-incomplete-btn'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('disables download when nothing usable is present in terminal coverage', () => {
    const emptyFailureResult: OcrDocumentResult = {
      ...sampleResult,
      pages: [],
      coverage: {
        schemaVersion: 1,
        documentFingerprint: 'test-fp',
        scope: 'all',
        requestedPageIndexes: [0],
        verified: true,
        outcomes: [
          { pageIndex: 0, pageNumber: 1, status: 'failed', sourceKind: 'none', usableOutput: false, errorMessage: 'Crash' },
        ],
        counts: {
          requested: 1,
          completed: 0,
          blank: 0,
          failed: 1,
          timedOut: 0,
          cancelled: 0,
          pending: 0,
          incomplete: 1,
          usable: 0,
        },
        terminalState: 'failed',
      },
    };

    render(<OcrStructuredExportPanel ocrResult={emptyFailureResult} />);
    expect(screen.getByTestId('ocr-export-download-btn')).toBeDisabled();
    expect(screen.getByTestId('ocr-export-incomplete-pages')).toHaveTextContent('1');
  });

  it('forwards explicit corrections into Markdown preview and JSON AST correctionIds', () => {
    const correction = createOcrCorrection({
      id: 'corr-panel-1',
      documentFingerprint: sampleResult.documentFingerprint,
      pageIndex: 0,
      targetId: 'p1',
      targetType: 'block',
      originalText: 'Net revenue increased by 14% year over year.',
      correctedText: 'Net revenue rose 18% year over year.',
      bbox: { x: 50, y: 90, width: 400, height: 30 },
    });
    const corrected = applyOcrCorrectionsToDocument(sampleResult, [correction]);

    render(
      <OcrStructuredExportPanel
        ocrResult={corrected}
        documentFingerprint={sampleResult.documentFingerprint}
        corrections={[correction]}
      />,
    );

    const preview = screen.getByTestId('ocr-export-preview');
    expect(preview.textContent).toContain('Net revenue rose 18% year over year.');

    fireEvent.click(screen.getByTestId('ocr-export-tab-json'));
    expect(preview.textContent).toContain('"corr-panel-1"');
  });

  it('downloads Markdown ZIP with asset crops, supports cancellation, and preserves standalone .md on crop errors', async () => {
    const createObjectURLMock = vi.fn().mockReturnValue('blob:mock-zip-url');
    const revokeObjectURLMock = vi.fn();
    global.URL.createObjectURL = createObjectURLMock;
    global.URL.revokeObjectURL = revokeObjectURLMock;

    const eqRegion = createOcrRegion({
      id: 'reg-zip-eq',
      geometryProvenance: 'pdf-user-space-v2',
      documentFingerprint: 'test-fp',
      pageIndex: 0,
      mode: 'review',
      exportMark: 'equation',
      bbox: { x: 50, y: 120, width: 220, height: 32 },
    });

    // 1) Missing source PDF shows clear ZIP error while keeping standalone .md enabled
    const { rerender } = render(
      <OcrStructuredExportPanel
        ocrResult={sampleResult}
        documentFingerprint="test-fp"
        regions={[eqRegion]}
        pdfBytes={null}
      />,
    );

    expect(screen.getByTestId('ocr-export-download-btn')).toBeEnabled();
    fireEvent.click(screen.getByTestId('ocr-export-download-zip-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('ocr-export-zip-error')).toHaveTextContent(/reg-zip-eq/);
    });
    expect(screen.getByTestId('ocr-export-zip-error')).toHaveTextContent(/Standalone \.md download remains available/);
    expect(screen.getByTestId('ocr-export-download-btn')).toBeEnabled();

    // 2) Source mismatch clearly names failing region and prevents ZIP creation
    rerender(
      <OcrStructuredExportPanel
        ocrResult={sampleResult}
        documentFingerprint="test-fp"
        regions={[eqRegion]}
        pdfBytes={new Uint8Array([1, 2, 3, 4])}
        sourceFingerprintMismatch
      />,
    );
    fireEvent.click(screen.getByTestId('ocr-export-download-zip-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('ocr-export-zip-error')).toHaveTextContent(/does not match/i);
    });

    // 3) Successful sequential ZIP build populates telemetry & calls downloadBlob
    const onZipExported = vi.fn();
    rerender(
      <OcrStructuredExportPanel
        ocrResult={sampleResult}
        documentFingerprint="test-fp"
        regions={[eqRegion]}
        pdfBytes={new Uint8Array([0x25, 0x50, 0x44, 0x46])}
        onZipExported={onZipExported}
        onZipCropRasterize={async () => ({
          imageBytes: VALID_PNG_BYTES,
          width: 440,
          height: 64,
        })}
      />,
    );

    fireEvent.click(screen.getByTestId('ocr-export-download-zip-btn'));
    await waitFor(() => {
      expect(onZipExported).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('ocr-export-zip-error')).toBeNull();
    const root = screen.getByTestId('ocr-structured-export-panel');
    expect(root.getAttribute('data-zip-crop-count')).toBe('1');
    expect(root.getAttribute('data-zip-peak-live-crops')).toBe('1');

    // 4) In-flight cancellation delivers no ZIP
    rerender(
      <OcrStructuredExportPanel
        ocrResult={sampleResult}
        documentFingerprint="test-fp"
        regions={[eqRegion]}
        pdfBytes={new Uint8Array([0x25, 0x50, 0x44, 0x46])}
        onZipExported={onZipExported}
        onZipCropRasterize={async ({ signal }) => new Promise<Uint8Array>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new DOMException('Cancelled', 'AbortError'));
          });
        })}
      />,
    );

    fireEvent.click(screen.getByTestId('ocr-export-download-zip-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('ocr-export-cancel-zip-btn')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('ocr-export-cancel-zip-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('ocr-export-status-message')).toHaveTextContent(/cancelled/i);
    });
    expect(onZipExported).toHaveBeenCalledTimes(1);
  });
});
