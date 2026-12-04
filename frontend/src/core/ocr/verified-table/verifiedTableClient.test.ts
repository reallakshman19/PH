import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OcrEnginePageInput } from '../engines/ocrEngineContract';
import { readVerifiedTable } from './verifiedTableClient';

const source: OcrEnginePageInput = {
  pageIndex: 0,
  imageBytes: new Uint8Array([10, 20, 30]),
  width: 200,
  height: 100,
};

afterEach(() => vi.unstubAllGlobals());

describe('verified table worker ownership', () => {
  it('does not create a worker for an already-cancelled request', async () => {
    const allocated = vi.fn();
    vi.stubGlobal('Worker', class {
      constructor() { allocated(); }
    });
    const owner = new AbortController();
    owner.abort();
    await expect(readVerifiedTable(source, owner.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(allocated).not.toHaveBeenCalled();
  });

  it('terminates the worker on cancellation and transfers only an owned copy of source pixels', async () => {
    const posted = vi.fn();
    const terminated = vi.fn();
    vi.stubGlobal('Worker', class {
      postMessage = posted;
      terminate = terminated;
    });
    const owner = new AbortController();
    const languageHints = ['eng', 'ara'];
    const operation = readVerifiedTable(source, owner.signal, { comparePaddle: true, languageHints });

    const [request, transfer] = posted.mock.calls[0];
    expect(request.comparePaddle).toBe(true);
    expect(request.languageHints).toEqual(languageHints);
    expect(request.bytes).toEqual(source.imageBytes);
    expect(request.bytes.buffer).not.toBe(source.imageBytes.buffer);
    expect(transfer).toEqual([request.bytes.buffer]);

    owner.abort('table selection moved');
    await expect(operation).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' });
    expect(terminated).toHaveBeenCalledTimes(1);
    expect(source.imageBytes).toEqual(new Uint8Array([10, 20, 30]));
  });
});
