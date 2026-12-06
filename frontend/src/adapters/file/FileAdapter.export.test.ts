import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  downloadBlob: vi.fn(),
}));

vi.mock('@/core/document/download', () => ({
  downloadBlob: mocks.downloadBlob,
}));

vi.mock('@/core/logger/service', () => ({
  log: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
}));

import { FileAdapter } from './FileAdapter';

describe('FileAdapter PDF export picker fallback', () => {
  const originalSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
  const originalSavePicker = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
  const savePicker = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: true,
    });
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: savePicker,
    });
  });

  afterEach(() => {
    if (originalSecureContext) {
      Object.defineProperty(window, 'isSecureContext', originalSecureContext);
    } else {
      Reflect.deleteProperty(window, 'isSecureContext');
    }
    if (originalSavePicker) {
      Object.defineProperty(window, 'showSaveFilePicker', originalSavePicker);
    } else {
      Reflect.deleteProperty(window, 'showSaveFilePicker');
    }
  });

  it('downloads the finished PDF when asynchronous export loses picker activation', async () => {
    savePicker.mockRejectedValueOnce(new DOMException(
      'Must be handling a user gesture to show a file picker.',
      'SecurityError',
    ));

    const result = await FileAdapter.savePdfBytes(
      new Uint8Array([1, 2, 3]), 'large-review.pdf', null,
    );

    expect(result).toBeNull();
    expect(mocks.downloadBlob).toHaveBeenCalledWith(
      expect.any(Blob), 'large-review.pdf',
    );
  });

  it('does not turn a cancelled save dialog into a download', async () => {
    savePicker.mockRejectedValueOnce(new DOMException(
      'The user aborted a request.', 'AbortError',
    ));

    await expect(FileAdapter.savePdfBytes(
      new Uint8Array([1, 2, 3]), 'cancelled.pdf', null,
    )).rejects.toMatchObject({ name: 'AbortError' });

    expect(mocks.downloadBlob).not.toHaveBeenCalled();
  });

  it('uses the selected handle when the picker is available', async () => {
    const write = vi.fn(async () => undefined);
    const close = vi.fn(async () => undefined);
    const handle = {
      createWritable: vi.fn(async () => ({ write, close })),
    } as unknown as FileSystemFileHandle;
    savePicker.mockResolvedValueOnce(handle);

    const result = await FileAdapter.savePdfBytes(
      new Uint8Array([1, 2, 3]), 'normal.pdf', null,
    );

    expect(result).toBe(handle);
    expect(write).toHaveBeenCalledWith(expect.any(ArrayBuffer));
    expect(close).toHaveBeenCalledTimes(1);
    expect(mocks.downloadBlob).not.toHaveBeenCalled();
  });

  it.each(['open', 'write', 'close'] as const)('classifies an AbortError during %s after a picker succeeds', async (stage) => {
    const failure = new DOMException('write unavailable', 'AbortError');
    const write = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn().mockResolvedValue(undefined);
    const abort = vi.fn().mockResolvedValue(undefined);
    const createWritable = vi.fn().mockResolvedValue({ write, close, abort });
    ({ open: createWritable, write, close })[stage].mockRejectedValueOnce(failure);
    savePicker.mockResolvedValueOnce({ createWritable });

    await expect(FileAdapter.savePdfBytes(new Uint8Array([1]), 'write-aborted.pdf', null))
      .rejects.toMatchObject({ stage, cause: failure });
    expect(write).toHaveBeenCalledTimes(stage === 'open' ? 0 : 1);
    expect(close).toHaveBeenCalledTimes(stage === 'close' ? 1 : 0);
    expect(abort).toHaveBeenCalledTimes(stage === 'open' ? 0 : 1);
    expect(mocks.downloadBlob).not.toHaveBeenCalled();
  });
});

describe('FileAdapter copy delivery receipts', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['NotAllowedError', 'SecurityError'])('downloads exactly once for a blocked picker (%s)', async (errorName) => {
    const download = vi.spyOn(FileAdapter, 'downloadBytes').mockImplementation(() => undefined);
    const bytes = new Uint8Array([1, 2, 3]);
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('showSaveFilePicker', vi.fn().mockRejectedValue(new DOMException('Blocked', errorName)));
    try {
      await expect(FileAdapter.deliverPdfCopy(bytes, 'copy.pdf')).resolves.toBe('download-started');
      expect(download).toHaveBeenCalledExactlyOnceWith(bytes, 'copy.pdf');
    } finally { download.mockRestore(); }
  });

  it.each(['NotAllowedError', 'AbortError'])('recovers a failed close (%s) with a separate download', async (errorName) => {
    const download = vi.spyOn(FileAdapter, 'downloadBytes').mockImplementation(() => undefined);
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('showSaveFilePicker', vi.fn().mockResolvedValue({
      createWritable: async () => ({
        write: vi.fn(),
        close: vi.fn().mockRejectedValue(new DOMException('Write not completed', errorName)),
      }),
    }));
    try {
      await expect(FileAdapter.deliverPdfCopy(new Uint8Array([1]), 'copy.pdf')).resolves.toBe('download-started');
      expect(download).toHaveBeenCalledExactlyOnceWith(new Uint8Array([1]), 'copy.pdf');
    } finally { download.mockRestore(); }
  });
});

describe('FileAdapter retained PDF file identity', () => {
  function fixture() {
    const input = new Uint8Array([1, 2, 3]);
    const foreign = new Uint8Array([4, 5, 6]); // Same size: metadata alone is not enough.
    const output = new Uint8Array([7, 8, 9]);
    const opened = { size: input.length, arrayBuffer: async () => input.buffer };
    const changed = { size: foreign.length, arrayBuffer: async () => foreign.buffer };
    const getFile = vi.fn().mockResolvedValue(opened);
    const write = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn().mockResolvedValue(undefined);
    const abort = vi.fn().mockResolvedValue(undefined);
    const createWritable = vi.fn().mockResolvedValue({ write, close, abort });
    const handle = { getFile, createWritable } as unknown as FileSystemFileHandle;
    const assertSnapshotCurrent = vi.fn();
    return { input, output, changed, getFile, write, close, abort, createWritable, handle, assertSnapshotCurrent };
  }

  it('does not open a write stream when the on-disk bytes already changed', async () => {
    const f = fixture();
    f.getFile.mockResolvedValueOnce(f.changed);
    const guard = { expectedFingerprint: await FileAdapter.hashBytes(f.input), assertSnapshotCurrent: f.assertSnapshotCurrent };
    await expect(FileAdapter.savePdfBytes(f.output, 'bound.pdf', f.handle, guard)).rejects.toThrow(/file on disk changed.*Download editable copy/);
    expect(f.createWritable).not.toHaveBeenCalled();
    expect(f.close).not.toHaveBeenCalled();
  });

  it('aborts the staged write if a second editor changed the file before close', async () => {
    const f = fixture();
    f.write.mockImplementationOnce(async () => { f.getFile.mockResolvedValue(f.changed); });
    const guard = { expectedFingerprint: await FileAdapter.hashBytes(f.input), assertSnapshotCurrent: f.assertSnapshotCurrent };
    await expect(FileAdapter.savePdfBytes(f.output, 'bound.pdf', f.handle, guard)).rejects.toThrow(/file on disk changed/);
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(f.close).not.toHaveBeenCalled();
    expect(f.abort).toHaveBeenCalledTimes(1);
  });

  it('requires proof of the bound file identity and allows unchanged bytes', async () => {
    const f = fixture();
    const guard = { expectedFingerprint: null as string | null, assertSnapshotCurrent: f.assertSnapshotCurrent };
    await expect(FileAdapter.savePdfBytes(f.output, 'bound.pdf', f.handle, guard)).rejects.toThrow(/could not be verified/);
    expect(f.createWritable).not.toHaveBeenCalled();

    guard.expectedFingerprint = await FileAdapter.hashBytes(f.input);
    await expect(FileAdapter.savePdfBytes(f.output, 'bound.pdf', f.handle, guard)).resolves.toBe(f.handle);
    expect(f.getFile).toHaveBeenCalledTimes(2);
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.abort).not.toHaveBeenCalled();
  });

  it('never opens the write stream if local edits changed while reading the target', async () => {
    const f = fixture();
    f.assertSnapshotCurrent.mockImplementation(() => { throw new Error('Snapshot changed'); });
    const guard = { expectedFingerprint: await FileAdapter.hashBytes(f.input), assertSnapshotCurrent: f.assertSnapshotCurrent };
    await expect(FileAdapter.savePdfBytes(f.output, 'bound.pdf', f.handle, guard)).rejects.toThrow('Snapshot changed');
    expect(f.createWritable).not.toHaveBeenCalled();
  });
});
