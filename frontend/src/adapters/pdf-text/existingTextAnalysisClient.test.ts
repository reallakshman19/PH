import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { checkExistingTextCapability } from './existingTextAnalysisClient';
import { evaluateExistingTextUiCapability } from './PdfLibExistingTextUiEvaluation';

vi.mock('./PdfLibExistingTextUiEvaluation', () => ({
  evaluateExistingTextUiCapability: vi.fn(),
}));

function analysisInput() {
  const revisionId = 'proof-revision';
  const span = buildExistingTextSpan({ revisionId, pageId: 'page-1', pageIndex: 0 }, {
    sourceIndex: 0,
    text: 'Original text',
    transform: [11, 0, 0, 11, 60, 600],
    width: 80,
    height: 11,
    direction: 'ltr',
    fontName: 'Helvetica',
    hasEol: true,
  });
  return { pdfBytes: new Uint8Array([1, 2, 3]), currentRevisionId: revisionId, span, replacementText: 'New text' };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('PDF text analysis worker', () => {
  it('retries an anonymous worker loading error using the same analyzer for this revision', async () => {
    const startWorker = vi.fn();
    const terminateWorker = vi.fn();
    vi.stubGlobal('Worker', class {
      onerror?: (event: Event) => void;
      constructor() { startWorker(); }
      postMessage() {
        queueMicrotask(() => this.onerror?.(new Event('error', { cancelable: true })));
      }
      terminate = terminateWorker;
    });
    const capability = { status: 'unavailable', reasons: ['The analyzed span has no source operator.'] } as const;
    vi.mocked(evaluateExistingTextUiCapability).mockResolvedValue({ ...capability, reasons: [...capability.reasons] });
    const input = analysisInput();
    await expect(checkExistingTextCapability(input)).resolves.toEqual(capability);
    const nextDraft = { ...input, replacementText: 'Other text' };
    await expect(checkExistingTextCapability(nextDraft)).resolves.toEqual(capability);
    expect(startWorker).toHaveBeenCalledTimes(1);
    expect(terminateWorker).toHaveBeenCalledTimes(1);
    expect(evaluateExistingTextUiCapability).toHaveBeenNthCalledWith(1, input);
    expect(evaluateExistingTextUiCapability).toHaveBeenNthCalledWith(2, nextDraft);
  });

  it('reports a document analysis error returned by a healthy worker without retrying it', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('Worker', class {
        onmessage?: (event: MessageEvent) => void;
        postMessage({ id }: { id: number }) {
          this.onmessage?.(new MessageEvent('message', { data: { id, error: 'Invalid PDF document.' } }));
        }
        terminate() {}
      });
      await expect(checkExistingTextCapability(analysisInput())).rejects.toThrow('Invalid PDF document.');
      expect(evaluateExistingTextUiCapability).not.toHaveBeenCalled();
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    }
  });
});
