import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';

import { useSessionStore } from '@/core/session/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { useCalloutStore } from '@/core/callout/store';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import {
  openDefaultPrintPdfWindow,
  showDefaultPrintPdfInWindow,
  printCurrentDocument,
  resolveDefaultPrintablePdfBytes,
} from './printPdfWorkflow';

async function createSamplePdf(pages = 2): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) {
    const page = doc.addPage([300, 400]);
    page.drawText(`Print Page ${i + 1}`, { x: 24, y: 340, size: 14 });
  }
  return doc.save();
}

describe('printPdfWorkflow', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useSessionStore.getState().clearDocument();
    useAnnotationStore.setState({
      annotations: [],
      nativeDeletionTombstones: [],
      hydratedDocumentKey: null,
      nativeIntegrity: {
        documentKey: null,
        status: 'LOADING',
      },
    });
    useCalloutStore.setState({ elements: [] });
    useWriterV2Store.setState({
      documentMeta: null,
      elements: [],
      currentDocumentFingerprint: null,
    });
  });

  it('shows an info toast and returns false when no document is open', async () => {
    const addToast = vi.fn();
    const ok = await printCurrentDocument(addToast);
    expect(ok).toBe(false);
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({
      type: 'info',
      title: 'No Document Open',
    }));
  });

  it('resolves workingBytes directly for an unannotated open PDF', async () => {
    const bytes = await createSamplePdf(2);
    useSessionStore.setState({
      workingBytes: bytes,
      fileName: 'sample.pdf',
      documentKey: 'doc-1',
    });

    const resolved = await resolveDefaultPrintablePdfBytes();
    expect(resolved).not.toBeNull();
    expect(resolved?.fileName).toBe('sample.pdf');
    expect(resolved?.bytes).toBe(bytes);
  });

  it('reserves the preview before calculating PDF bytes and hands it the PDF rather than images', async () => {
    const bytes = await createSamplePdf();
    const viewer = { closed: false, close: vi.fn() } as unknown as Window;
    const showPdfInWindow = vi.fn();
    const downloadPdf = vi.fn();
    const openPdfWindow = vi.fn(() => viewer);
    const addToast = vi.fn();
    const ok = await printCurrentDocument(addToast, {
      openPdfWindow, showPdfInWindow, downloadPdf,
      resolvePrintablePdfBytes: async () => {
        expect(openPdfWindow).toHaveBeenCalledTimes(1);
        return { bytes, fileName: 'A4 drawing.pdf' };
      },
    });
    expect(ok).toBe(true);
    const [, pdf, filename] = showPdfInWindow.mock.calls[0];
    expect(pdf.type).toBe('application/pdf');
    expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(bytes);
    expect(filename).toBe('A4-drawing-print.pdf');
    expect(downloadPdf).not.toHaveBeenCalled();
    expect(addToast).not.toHaveBeenCalled();
  });

  it('navigates a real placeholder document to the PDF Blob and revokes the URL only after close', () => {
    vi.useFakeTimers();
    try {
      const doc = document.implementation.createHTMLDocument('');
      const replace = vi.fn();
      const viewer = { document: doc, opener: window, closed: false, location: { replace } };
      vi.spyOn(window, 'open').mockReturnValue(viewer as unknown as Window);
      const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:print-test');
      const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      const opened = openDefaultPrintPdfWindow();
      expect(opened).toBe(viewer);
      expect(viewer.opener).toBeNull();
      expect(doc.body.textContent).toContain('Preparing');
      showDefaultPrintPdfInWindow(opened!, new Blob(['pdf']), 'test-print.pdf');
      expect(create).toHaveBeenCalledOnce();
      expect(replace).toHaveBeenCalledWith('blob:print-test');
      expect(doc.querySelector('a')?.download).toBe('test-print.pdf');
      vi.advanceTimersByTime(10000);
      expect(revoke).not.toHaveBeenCalled();
      viewer.closed = true;
      vi.advanceTimersByTime(5000);
      expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:print-test');
    } finally { vi.useRealTimers(); }
  });

  it('downloads the same vector PDF if the browser blocks the preview', async () => {
    const bytes = await createSamplePdf();
    const downloadPdf = vi.fn();
    const addToast = vi.fn();
    expect(await printCurrentDocument(addToast, {
      openPdfWindow: () => null,
      resolvePrintablePdfBytes: async () => ({ bytes, fileName: 'fallback.pdf' }),
      downloadPdf,
    })).toBe(true);
    const [pdf, name] = downloadPdf.mock.calls[0];
    expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(bytes);
    expect(name).toBe('fallback-print.pdf');
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Print PDF prepared' }));
  });

  it('cancels if the viewer was closed while the PDF was preparing', async () => {
    const viewer = { closed: false, close: vi.fn() };
    const downloadPdf = vi.fn();
    const showPdfInWindow = vi.fn();
    const bytes = await createSamplePdf();
    const addToast = vi.fn();
    expect(await printCurrentDocument(addToast, {
      openPdfWindow: () => viewer as unknown as Window, showPdfInWindow, downloadPdf,
      resolvePrintablePdfBytes: async () => {
        viewer.closed = true;
        return { bytes, fileName: 'cancelled.pdf' };
      },
    })).toBe(false);
    expect(downloadPdf).not.toHaveBeenCalled();
    expect(showPdfInWindow).not.toHaveBeenCalled();
  });

  it('closes the preview and reports preparation failures instead of printing a stale PDF', async () => {
    const viewer = { closed: false, close: vi.fn() } as unknown as Window;
    const addToast = vi.fn();
    const ok = await printCurrentDocument(addToast, {
      openPdfWindow: () => viewer,
      resolvePrintablePdfBytes: async () => { throw new Error('Simulated composition error'); },
    });

    expect(ok).toBe(false);
    expect(viewer.close).toHaveBeenCalledOnce();
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({
      type: 'error',
      title: 'Print Failed',
      message: 'Simulated composition error',
    }));
  });
});
