import { afterEach, describe, expect, it, vi } from 'vitest';
import { readNumericCrop } from './numericReadClient';

class FakeWorker {
  static instance: FakeWorker;
  onmessage: ((event: { data: unknown }) => void) | undefined;
  onerror: (() => void) | undefined;
  terminate = vi.fn();
  postMessage = vi.fn();
  constructor() { FakeWorker.instance = this; }
  emit(data: unknown) { this.onmessage?.({ data }); }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('optional numeric model', () => {
  it('returns the local baseline if the optional model stalls and terminates the worker', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const returned = readNumericCrop(new Uint8Array([1]), new AbortController().signal);
    const worker = FakeWorker.instance;
    worker.emit({ baseline: '62 h' });
    await vi.advanceTimersByTimeAsync(8_000);
    await expect(returned).resolves.toEqual({ tesseract: '62 h', outcome: 'unavailable' });
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('does not publish the baseline or optional result after cancellation', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const cancel = new AbortController();
    const returned = readNumericCrop(new Uint8Array([1]), cancel.signal);
    const worker = FakeWorker.instance;
    worker.emit({ baseline: '62 h' });
    const rejection = expect(returned).rejects.toBeDefined();
    cancel.abort();
    worker.emit({ review: { tesseract: '62 h', alternative: '6.2 h', outcome: 'additional' } });
    await rejection;
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
