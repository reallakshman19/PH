import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';

import { useSessionStore } from '@/core/session/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { useCalloutStore } from '@/core/callout/store';
import { captureDocumentMutationOwner } from '@/core/session/mutationOwner';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import {
  openDefaultPrintPdfWindow,
  showDefaultPrintPdfInWindow,
  hasPrintableDocument,
  openPreparedPrintPdf,
  preparePrintPdf,
  prepareSourceOnlyPrintPdf,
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

  it('has no printable document in an empty workspace', async () => {
    expect(hasPrintableDocument()).toBe(false);
    await expect(preparePrintPdf(new AbortController().signal)).rejects.toThrow('Open a PDF');
  });

  it('resolves workingBytes directly for an unannotated open PDF', async () => {
    const bytes = await createSamplePdf(2);
    useSessionStore.setState({
      workingBytes: bytes,
      fileName: 'sample.pdf',
      documentKey: 'doc-1',
    });
    useAnnotationStore.setState({
      hydratedDocumentKey: 'doc-1',
      nativeIntegrity: { documentKey: 'doc-1', status: 'COMPLETE' },
    });

    const resolved = await resolveDefaultPrintablePdfBytes();
    expect(resolved).not.toBeNull();
    expect(resolved?.fileName).toBe('sample.pdf');
    expect(resolved?.bytes).toBe(bytes);
  });

  it('waits for the current revision annotation load rather than failing immediately', async () => {
    const bytes = await createSamplePdf();
    useSessionStore.setState({ workingBytes: bytes, documentKey: 'new-revision', isReviewDirty: true });
    const prepared = resolveDefaultPrintablePdfBytes();
    const finished = vi.fn();
    void prepared.then(finished);
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();

    useAnnotationStore.setState({
      hydratedDocumentKey: 'old-revision',
      nativeIntegrity: { documentKey: 'old-revision', status: 'COMPLETE' },
    });
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    useAnnotationStore.setState({
      hydratedDocumentKey: 'new-revision',
      nativeIntegrity: { documentKey: 'new-revision', status: 'COMPLETE' },
    });
    expect((await prepared)?.bytes).toBe(bytes);
  });

  it('rejects unrecovered edits without silently printing source; offers only an explicit unchanged copy', async () => {
    const bytes = await createSamplePdf();
    useSessionStore.setState({
      workingBytes: bytes, documentKey: 'incomplete', fileName: 'sample.pdf', isReviewDirty: true,
    });
    useAnnotationStore.setState({
      hydratedDocumentKey: 'incomplete',
      nativeIntegrity: { documentKey: 'incomplete', status: 'INCOMPLETE' },
    });
    await expect(resolveDefaultPrintablePdfBytes()).rejects.toThrow('PDF annotation recovery did not complete');
    const owner = captureDocumentMutationOwner();
    const fallback = prepareSourceOnlyPrintPdf(owner);
    expect(fallback?.fileName).toBe('sample-without-unsaved-markup.pdf');
    expect(new Uint8Array(await fallback!.blob.arrayBuffer())).toEqual(bytes);
    useSessionStore.setState({ documentKey: 'another-revision' });
    expect(prepareSourceOnlyPrintPdf(owner)).toBeNull();
  });

  it('stops waiting for annotations when the document changes', async () => {
    const bytes = await createSamplePdf();
    useSessionStore.setState({ workingBytes: bytes, documentKey: 'old-revision', isReviewDirty: true });
    const prepared = resolveDefaultPrintablePdfBytes();
    useSessionStore.setState({ documentKey: 'another-revision' });
    await expect(prepared).rejects.toThrow('document changed');
  });

  it('prepares exact PDF bytes before opening the viewer on a separate action', async () => {
    const bytes = await createSamplePdf();
    const viewer = { closed: false, close: vi.fn() } as unknown as Window;
    const showPdfInWindow = vi.fn();
    const openPdfWindow = vi.fn(() => viewer);
    const prepared = await preparePrintPdf(new AbortController().signal, {
      resolvePrintablePdfBytes: async () => ({ bytes, fileName: 'A4 drawing.pdf' }),
    });
    expect(openPdfWindow).not.toHaveBeenCalled();
    expect(prepared.blob.type).toBe('application/pdf');
    expect(new Uint8Array(await prepared.blob.arrayBuffer())).toEqual(bytes);
    expect(openPreparedPrintPdf(prepared, { openPdfWindow, showPdfInWindow })).toBe(true);
    expect(showPdfInWindow).toHaveBeenCalledWith(viewer, prepared.blob, 'A4-drawing-print.pdf');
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
      expect(doc.title).toBe('PDF print preview');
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

  it('retains the prepared PDF if the viewer is blocked', async () => {
    const bytes = await createSamplePdf();
    const prepared = await preparePrintPdf(new AbortController().signal, {
      resolvePrintablePdfBytes: async () => ({ bytes, fileName: 'fallback.pdf' }),
    });
    expect(openPreparedPrintPdf(prepared, { openPdfWindow: () => null })).toBe(false);
    expect(new Uint8Array(await prepared.blob.arrayBuffer())).toEqual(bytes);
  });

  it('ends a stalled preparation on timeout instead of leaving a preparing tab', async () => {
    vi.useFakeTimers();
    try {
      const result = preparePrintPdf(new AbortController().signal, {
        resolvePrintablePdfBytes: () => new Promise(() => {}), timeoutMs: 60_000,
      });
      const assertions = expect(result).rejects.toThrow('took too long');
      await vi.advanceTimersByTimeAsync(60_000);
      await assertions;
    } finally { vi.useRealTimers(); }
  });

  it('cancels preparation and never delivers a late result', async () => {
    const controller = new AbortController();
    let complete!: () => void;
    const bytes = await createSamplePdf();
    const result = preparePrintPdf(controller.signal, {
      resolvePrintablePdfBytes: () => new Promise(resolve => {
        complete = () => resolve({ bytes, fileName: 'cancelled.pdf' });
      }),
    });
    await Promise.resolve();
    const assertions = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    complete();
    await assertions;
  });

  it('does not start composition when already cancelled before it could begin', async () => {
    const controller = new AbortController();
    const resolvePrintablePdfBytes = vi.fn(async () => null);
    const result = preparePrintPdf(controller.signal, { resolvePrintablePdfBytes });
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(resolvePrintablePdfBytes).not.toHaveBeenCalled();
  });

  it('reports a composition error without replacing it with original bytes', async () => {
    await expect(preparePrintPdf(new AbortController().signal, {
      resolvePrintablePdfBytes: async () => { throw new Error('Simulated composition error'); },
    })).rejects.toThrow('Simulated composition error');
  });
});
