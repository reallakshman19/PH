import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const mocks = vi.hoisted(() => ({
  deliverPdfCopy: vi.fn(async (): Promise<'saved' | 'download-started' | 'cancelled'> => 'download-started'),
  downloadBytes: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock('@/adapters/file/FileAdapter', () => ({
  FileAdapter: {
    MAX_PDF_SIZE_MB: 100,
    MAX_PDF_SIZE_BYTES: 100 * 1024 * 1024,
    deliverPdfCopy: mocks.deliverPdfCopy,
    downloadBytes: mocks.downloadBytes,
    hashBytes: vi.fn(async () => 'sha256:mock'),
  },
}));

vi.mock('@/core/toast/store', () => ({
  useToastStore: (selector: (s: unknown) => unknown) => selector({ addToast: mocks.addToast }),
}));

import { useSessionStore } from '@/core/session/store';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { PdfAExportDialog } from '../PdfAExportDialog';

async function makeTestPdf(transparent = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText('Archival Dialog Test', { x: 72, y: 720, font, size: 12 });
  if (transparent) {
    page.drawRectangle({ x: 72, y: 650, width: 100, height: 30, color: rgb(1, 1, 0), opacity: 0.4 });
  }
  return doc.save();
}

describe('PdfAExportDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useWriterV2Store.getState().clearWriterV2();
  });

  it('runs live preflight, edits metadata, and exports a PDF/A-2b candidate and internal JSON without mutating session', async () => {
    const bytes = await makeTestPdf(false);
    useSessionStore.setState({
      workingBytes: bytes,
      originalBytes: bytes,
      fileName: 'contract.pdf',
      documentKey: 'sha256:contract',
      pageCount: 1,
    });

    const onClose = vi.fn();
    render(<PdfAExportDialog isOpen onClose={onClose} />);

    await waitFor(() => {
      expect(screen.getByTestId('pdfa-check-PDFA-FONTS-STD14')).toBeInTheDocument();
    });

    const titleInput = screen.getByLabelText('Document Title') as HTMLInputElement;
    expect(titleInput.value).toBe('contract');
    fireEvent.change(titleInput, { target: { value: 'Executed Contract 2026' } });

    const submit = screen.getByTestId('pdfa-export-submit');
    expect(submit).not.toBeDisabled();
    fireEvent.click(submit);

    await waitFor(() => {
      expect(mocks.deliverPdfCopy).toHaveBeenCalledTimes(1);
    });

    const [savedBytes, savedName] = mocks.deliverPdfCopy.mock.calls[0] as unknown as [Uint8Array, string];
    expect(savedName).toBe('contract-pdfa-2b-candidate.pdf');
    expect(savedBytes.length).toBeGreaterThan(0);
    expect(mocks.downloadBytes).toHaveBeenCalledTimes(1);
    expect(mocks.downloadBytes.mock.calls[0][1]).toBe('contract-pdfa-2b-preflight.json');
    expect(useSessionStore.getState().workingBytes).toBe(bytes);
    expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({
      type: 'info',
      title: 'PDF/A Candidate Only',
      message: expect.stringMatching(/^Download started.*Validate this file independently/),
    }));
    expect(onClose).toHaveBeenCalled();
  });

  it('does not emit a JSON report or claim export when the save picker is cancelled', async () => {
    const bytes = await makeTestPdf();
    useSessionStore.setState({ workingBytes: bytes, originalBytes: bytes, fileName: 'cancel.pdf' });
    mocks.deliverPdfCopy.mockResolvedValueOnce('cancelled');
    const onClose = vi.fn();
    render(<PdfAExportDialog isOpen onClose={onClose} />);

    const submit = screen.getByTestId('pdfa-export-submit');
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Export Cancelled' })));
    expect(screen.getByTestId('pdfa-export-dialog')).toBeVisible();
    expect(mocks.downloadBytes).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('exports an ordinary warned PDF when PDF/A-1b transparency cannot be remediated', async () => {
    const bytes = await makeTestPdf(true);
    useSessionStore.setState({
      workingBytes: bytes,
      originalBytes: bytes,
      fileName: 'translucent.pdf',
      documentKey: 'sha256:transp',
      pageCount: 1,
    });

    render(<PdfAExportDialog isOpen onClose={vi.fn()} initialConformance="PDFA_1B" />);

    await waitFor(() => {
      expect(screen.getByTestId('pdfa-check-PDFA-TRANSP')).toBeInTheDocument();
    });

    const submit = screen.getByTestId('pdfa-export-submit');
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.addToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ordinary PDF exported with warnings' })));
    expect(mocks.deliverPdfCopy).toHaveBeenCalledWith(expect.any(Uint8Array), 'translucent-ordinary-pdf-with-warnings.pdf');
    expect(mocks.downloadBytes).not.toHaveBeenCalled();
    expect(useSessionStore.getState().workingBytes).toBe(bytes);
  });
});
