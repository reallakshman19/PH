import {
  describe,
  expect,
  it,
} from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  PDFDocument,
} from 'pdf-lib';
import { getOcrProfile } from '@/core/ocr/ocrProfiles';
import { mockOcrEngine } from '@/core/ocr/engines/mockOcrEngine';
import type { OcrSearchablePdfExportResult } from '@/core/ocr/ocrSearchablePdfExport';
import { OcrSearchablePdfExportPanel } from '../OcrSearchablePdfExportPanel';

describe('OcrSearchablePdfExportPanel', () => {
  it('renders searchable PDF export panel', () => {
    render(
      <OcrSearchablePdfExportPanel
        pdfBytes={null}
        ocrResult={null}
      />,
    );

    expect(screen.getByTestId('ocr-searchable-pdf-export-panel')).toBeTruthy();
    expect(screen.getByText('Searchable OCR PDF')).toBeTruthy();
    expect(screen.getByTestId('ocr-searchable-pdf-export-button')).toBeDisabled();
  });

  it('exports searchable PDF when inputs exist and exposes visible output actions', async () => {
    const pdfBytes = await createBlankPdfBytes();
    const ocrResult = await createMockOcrResult();
    let exported: OcrSearchablePdfExportResult | null = null;

    render(
      <OcrSearchablePdfExportPanel
        pdfBytes={pdfBytes}
        ocrResult={ocrResult}
        onExported={(result) => {
          exported = result;
        }}
      />,
    );

    fireEvent.click(screen.getByTestId('ocr-searchable-pdf-export-button'));

    await waitFor(() => {
      expect(exported).not.toBeNull();
    });

    const result = exported as unknown as OcrSearchablePdfExportResult;
    expect(result.embeddedTextItemCount).toBeGreaterThan(0);
    expect(screen.getByTestId('ocr-searchable-pdf-message')).toBeTruthy();
    expect(screen.getByText(/Searchable PDF created/)).toBeTruthy();
    expect(screen.getByTestId('ocr-searchable-pdf-output-actions')).toBeTruthy();
    expect(screen.getByTestId('ocr-searchable-pdf-download-button')).toBeTruthy();
  });

  it('labels partial exports with omitted text and pages and blocks export during OCR', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([595, 842]);
    pdf.addPage([595, 842]);
    const pdfBytes = await pdf.save();
    const ocrResult = await createMockOcrResult();
    const page = ocrResult.pages[0]!;
    page.words = [
      { ...page.words![0]!, text: '⌀168.3' },
      { ...page.words![1]!, text: '工程' },
    ];
    const props = { pdfBytes, ocrResult };
    const { rerender } = render(<OcrSearchablePdfExportPanel {...props} isOcrRunning />);
    const create = screen.getByTestId('ocr-searchable-pdf-export-button');
    expect(create).toBeDisabled();

    rerender(<OcrSearchablePdfExportPanel {...props} />);
    fireEvent.click(create);
    await screen.findByText(/Partial searchable PDF created/);
    expect(screen.getByText('All 2 pages are included.')).toBeTruthy();
    expect(screen.getByText('OCR text added: 1.')).toBeTruthy();
    expect(screen.getByText('Outside the OCR request: 2. These pages are included without adding OCR text.')).toBeTruthy();
    expect(screen.getByText('工程')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download partial PDF' })).toBeTruthy();

    rerender(<OcrSearchablePdfExportPanel {...props} isOcrRunning />);
    expect(screen.queryByRole('button', { name: 'Download partial PDF' })).toBeNull();
  });

  it('supports line layer and confidence threshold settings', async () => {
    const pdfBytes = await createBlankPdfBytes();
    const ocrResult = await createMockOcrResult();
    let exported: OcrSearchablePdfExportResult | null = null;

    render(
      <OcrSearchablePdfExportPanel
        pdfBytes={pdfBytes}
        ocrResult={ocrResult}
        onExported={(result) => {
          exported = result;
        }}
      />,
    );

    const settings = screen.getByTestId('ocr-searchable-advanced-settings') as HTMLDetailsElement;
    expect(settings.open).toBe(false);
    fireEvent.click(screen.getByText('Searchable PDF settings'));
    expect(settings.open).toBe(true);

    fireEvent.change(screen.getByTestId('ocr-searchable-layer-mode'), {
      target: {
        value: 'line',
      },
    });

    fireEvent.change(screen.getByTestId('ocr-searchable-min-confidence'), {
      target: {
        value: '0.7',
      },
    });

    fireEvent.click(screen.getByTestId('ocr-searchable-pdf-export-button'));

    await waitFor(() => {
      expect(exported).not.toBeNull();
    });

    const result = exported as unknown as OcrSearchablePdfExportResult;
    const page = ocrResult.pages[0]!;
    expect(result.embeddedTextItemCount).toBe(page.lines!.length - 1);
  });

  it('supports debug visible mode', async () => {
    const pdfBytes = await createBlankPdfBytes();
    const ocrResult = await createMockOcrResult();
    let exported: OcrSearchablePdfExportResult | null = null;

    render(
      <OcrSearchablePdfExportPanel
        pdfBytes={pdfBytes}
        ocrResult={ocrResult}
        onExported={(result) => {
          exported = result;
        }}
      />,
    );

    const settings = screen.getByTestId('ocr-searchable-advanced-settings') as HTMLDetailsElement;
    expect(settings.open).toBe(false);
    fireEvent.click(screen.getByText('Searchable PDF settings'));

    fireEvent.click(screen.getByTestId('ocr-searchable-debug-visible'));
    fireEvent.click(screen.getByTestId('ocr-searchable-pdf-export-button'));

    await waitFor(() => {
      expect(exported).not.toBeNull();
    });

    const result = exported as unknown as OcrSearchablePdfExportResult;
    expect(result.bytes.length).toBeGreaterThan(pdfBytes.length);
  });
});

async function createBlankPdfBytes(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]);

  return pdf.save({
    useObjectStreams: false,
  });
}

async function createMockOcrResult() {
  return mockOcrEngine.recognize({
    documentFingerprint: 'doc-searchable-pdf-panel',
    profile: getOcrProfile('clean-scan'),
    pages: [
      {
        pageIndex: 0,
        imageBytes: new Uint8Array([1, 2, 3]),
        width: 595,
        height: 842,
      },
    ],
  });
}
