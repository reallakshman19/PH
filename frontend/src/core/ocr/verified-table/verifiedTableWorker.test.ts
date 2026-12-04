import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerifiedTableWorkerMessage } from './verifiedTableTypes';

const { startTesseract, locateGrid, rectify, prepare, readCell, readPaddle } = vi.hoisted(() => ({
  startTesseract: vi.fn(), locateGrid: vi.fn(), rectify: vi.fn(), prepare: vi.fn(),
  readCell: vi.fn(), readPaddle: vi.fn(),
}));

vi.mock('../engines/tesseractJsEngine', async importOriginal => ({
  ...await importOriginal<typeof import('../engines/tesseractJsEngine')>(),
  createDefaultTesseractWorker: startTesseract,
}));
vi.mock('./verifiedTableRaster', () => ({ locateVerifiedTable: locateGrid, rectifyVerifiedTableCell: rectify }));
vi.mock('./verifiedTableCellReading', () => ({ prepareVerifiedTableCell: prepare, readVerifiedTableCell: readCell }));
vi.mock('../verified-table-model/paddleTableRecognizer', () => ({ recognizePaddleTableCell: readPaddle }));

describe('requested ruled-table Paddle comparison', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    { languageHints: undefined, language: 'eng' },
    { languageHints: ['eng', 'ara'], language: 'eng+ara' },
  ])('attempts an independent raw-cell comparison after $language baseline startup fails', async ({ languageHints, language }) => {
    const postMessage = vi.fn<(event: VerifiedTableWorkerMessage) => void>();
    const scope = { postMessage, onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined };
    vi.stubGlobal('self', scope);
    const bitmap = { width: 400, height: 300, close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
    const cell = { id: 'r1c1', text: '', status: 'unread', sourceRect: { x: 25, y: 30, width: 100, height: 60 } };
    const source = { cell };
    locateGrid.mockReturnValue([[source]]);
    startTesseract.mockRejectedValue(new Error('Baseline unavailable'));
    const original = { id: 'raw-crop' };
    const treated = { id: 'treated-crop' };
    rectify.mockReturnValue('rectified-cell');
    prepare.mockReturnValue({ kind: 'prepared', original, cleaned: treated });
    readPaddle.mockResolvedValue('8.00 V');

    await import('./verifiedTableWorker');
    const cellPreprocessing = { mode: 'contrast' };
    await scope.onmessage?.(new MessageEvent('message', {
      data: { bytes: Uint8Array.of(1), comparePaddle: true, cellPreprocessing, languageHints },
    }));

    expect(locateGrid).toHaveBeenCalledWith(bitmap);
    expect(startTesseract).toHaveBeenCalledWith(language);
    expect(readCell).not.toHaveBeenCalled();
    expect(rectify).toHaveBeenCalledWith(bitmap, source);
    expect(prepare).toHaveBeenCalledWith('rectified-cell', cellPreprocessing);
    expect(readPaddle).toHaveBeenCalledWith(original, expect.any(AbortSignal));
    expect(postMessage).toHaveBeenCalledWith({
      kind: 'result',
      draft: {
        width: 400, height: 300, recognitionStatus: 'unavailable', comparisonStatus: 'complete',
        rows: [[{ id: 'r1c1', sourceRect: cell.sourceRect, text: '', status: 'unread', paddleText: '8.00 V' }]],
      },
    });
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
});
