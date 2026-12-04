import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  runPaddlePagePreview,
  type PaddlePagePreviewResult,
} from '@/core/ocr/paddle-page-preview/paddlePagePreview';
import { PaddlePagePreviewPanel } from '../PaddlePagePreviewPanel';

vi.mock('@/core/ocr/paddle-page-preview/paddlePagePreview', () => ({
  runPaddlePagePreview: vi.fn(),
}));

const run = vi.mocked(runPaddlePagePreview);
const initialSource = {
  documentFingerprint: 'source-document',
  pageIndex: 1,
  pdfBytes: new Uint8Array([1]),
};

function pendingPreview() {
  let resolve!: (result: PaddlePagePreviewResult) => void;
  const promise = new Promise<PaddlePagePreviewResult>((finish) => { resolve = finish; });
  return { promise, resolve };
}

async function startPreview() {
  fireEvent.click(screen.getByRole('button', { name: 'Compare page 2 with PaddleOCR' }));
  await waitFor(() => expect(run).toHaveBeenCalledOnce());
  return run.mock.calls[0][0].signal;
}

describe('PaddlePagePreviewPanel', () => {
  beforeEach(() => {
    run.mockReset();
  });

  it('starts on request and displays the partial result in output order', async () => {
    run.mockResolvedValue({ pageIndex: 1, rasterWidth: 200, rasterHeight: 120, inputScope: 'image-regions', status: 'partial', lines: ['First line', 'Second line'] });
    render(<PaddlePagePreviewPanel {...initialSource} />);

    expect(run).toHaveBeenCalledTimes(0);
    await startPreview();

    expect(run).toHaveBeenCalledWith({ ...initialSource, signal: expect.any(AbortSignal) });
    expect(await screen.findByLabelText('PaddleOCR recognized text')).toHaveTextContent('First line Second line');
    expect(screen.getByRole('status')).toHaveTextContent('PaddleOCR returned a partial result.');
    expect(screen.getByText('Scanned image regions only · 200 × 120 px · Review only')).toBeInTheDocument();
  });

  it('cancels a request and discards a late reply after a retry', async () => {
    const first = pendingPreview();
    run.mockReturnValueOnce(first.promise);
    run.mockResolvedValueOnce({ pageIndex: 1, rasterWidth: 200, rasterHeight: 120, inputScope: 'page', status: 'no-text-detected', lines: [] });
    render(<PaddlePagePreviewPanel {...initialSource} />);

    const signal = await startPreview();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel PaddleOCR preview' }));
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent('PaddleOCR preview canceled.');

    fireEvent.click(screen.getByRole('button', { name: 'Compare page 2 with PaddleOCR' }));
    expect(await screen.findByText('PaddleOCR detected no text on this page.')).toBeInTheDocument();
    await act(async () => first.resolve({ pageIndex: 1, rasterWidth: 200, rasterHeight: 120, inputScope: 'page', status: 'recognized', lines: ['Stale reply'] }));
    expect(screen.queryByText('Stale reply')).not.toBeInTheDocument();
  });

  it.each([
    { change: 'document', next: { documentFingerprint: 'different-document' } },
    { change: 'page', next: { pageIndex: 2 } },
    { change: 'PDF bytes', next: { pdfBytes: new Uint8Array([2]) } },
    { change: 'normal OCR starts', next: { disabled: true } },
  ])('invalidates the request when $change changes', async ({ next }) => {
    const pending = pendingPreview();
    run.mockReturnValue(pending.promise);
    const { rerender } = render(<PaddlePagePreviewPanel {...initialSource} />);

    const signal = await startPreview();
    rerender(<PaddlePagePreviewPanel {...initialSource} {...next} />);
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole('button', { name: 'Cancel PaddleOCR preview' })).not.toBeInTheDocument();

    await act(async () => pending.resolve({ pageIndex: 1, rasterWidth: 200, rasterHeight: 120, inputScope: 'page', status: 'recognized', lines: ['Stale reply'] }));
    expect(screen.queryByText('Stale reply')).not.toBeInTheDocument();

    rerender(<PaddlePagePreviewPanel {...initialSource} />);
    expect(screen.getByRole('button', { name: 'Compare page 2 with PaddleOCR' })).toBeEnabled();
  });
  it('passes only the requested crop to OCR and reports its actual raster', async () => {
    const region = { id: 'equation-area', bbox: { x: 10, y: 20, width: 50, height: 25 } };
    run.mockResolvedValue({ pageIndex: 1, rasterWidth: 200, rasterHeight: 100, inputScope: 'area', status: 'no-text-detected', lines: [] });
    render(<PaddlePagePreviewPanel {...initialSource} region={region} />);

    fireEvent.click(screen.getByRole('button', { name: 'Compare area with PaddleOCR' }));
    expect(await screen.findByText('PaddleOCR detected no text in this area.')).toBeInTheDocument();
    expect(screen.getByText('Original pixels · 200 × 100 px · Review only')).toBeInTheDocument();
    expect(run).toHaveBeenCalledWith({ ...initialSource, region: region.bbox, signal: expect.any(AbortSignal) });
  });

  it('loads original source PDF bytes only for an explicit, uncancelled comparison', async () => {
    const region = { id: 'equation-area', bbox: { x: 10, y: 20, width: 50, height: 25 } };
    let finish!: (bytes: Uint8Array) => void;
    const request = new Promise<Uint8Array>(resolve => { finish = resolve; });
    const loadPdfBytes = vi.fn<(signal: AbortSignal) => Promise<Uint8Array>>(() => request);
    render(<PaddlePagePreviewPanel documentFingerprint="source-document" pageIndex={1} region={region}
      loadPdfBytes={loadPdfBytes} />);

    expect(loadPdfBytes).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Compare area with PaddleOCR' }));
    await waitFor(() => expect(loadPdfBytes).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel PaddleOCR preview' }));
    expect(loadPdfBytes.mock.calls[0][0].aborted).toBe(true);
    await act(async () => finish(new Uint8Array([7])));
    expect(run).not.toHaveBeenCalled();
  });

  it('discards an area result if the selected rectangle changes before it finishes', async () => {
    const region = { id: 'equation-area', bbox: { x: 10, y: 20, width: 50, height: 25 } };
    const pending = pendingPreview();
    run.mockReturnValue(pending.promise);
    const { rerender } = render(<PaddlePagePreviewPanel {...initialSource} region={region} />);

    fireEvent.click(screen.getByRole('button', { name: 'Compare area with PaddleOCR' }));
    await waitFor(() => expect(run).toHaveBeenCalledOnce());
    const signal = run.mock.calls[0][0].signal;
    rerender(<PaddlePagePreviewPanel {...initialSource} region={{ ...region, bbox: { ...region.bbox, y: 21 } }} />);
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve({
      pageIndex: 1, rasterWidth: 200, rasterHeight: 100, inputScope: 'area', status: 'recognized', lines: ['Previous crop'],
    }));
    expect(screen.queryByText('Previous crop')).not.toBeInTheDocument();
  });

});
