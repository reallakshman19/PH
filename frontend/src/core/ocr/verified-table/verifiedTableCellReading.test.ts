import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TesseractWorkerLike } from '../engines/tesseractJsEngine';
import { prepareVerifiedTableCell, readVerifiedTableCell } from './verifiedTableCellReading';

// Only the pixels read/written by cell preparation are exercised here.
// Cropping records its source, so the test can distinguish raw from treated input.
class CellCanvas {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  drawnSource?: CellCanvas;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  }

  getContext() {
    return {
      getImageData: (): ImageData => ({
        width: this.width, height: this.height, colorSpace: 'srgb', data: this.pixels.slice(),
      }),
      putImageData: (image: ImageData) => { this.pixels.set(image.data); },
      fillRect: () => { this.pixels.fill(255); },
      drawImage: (source: CellCanvas) => { this.drawnSource = source; },
    };
  }

  async convertToBlob() { return new Blob(); }
}

describe('verified muted table cells', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('recovers faint ink with selected cleanup and keeps a treated-only reading for review', async () => {
    vi.stubGlobal('OffscreenCanvas', CellCanvas);
    const cellCanvas = new CellCanvas(20, 16);
    for (let y = 0; y < cellCanvas.height; y++) {
      for (let x = 0; x < cellCanvas.width; x++) {
        const i = 4 * (y * cellCanvas.width + x);
        const luma = x >= 3 && x <= 8 && y >= 4 && y <= 12 ? 170 : 245;
        cellCanvas.pixels.fill(luma, i, i + 3);
      }
    }
    const source = cellCanvas as unknown as OffscreenCanvas;
    expect(prepareVerifiedTableCell(source)).toEqual({ kind: 'unread' });
    const reading = prepareVerifiedTableCell(source, { mode: 'contrast' });
    if (reading.kind !== 'prepared') throw new Error('Cleanup did not recover the faint cell.');

    const firstInk = 4 * cellCanvas.width + 3;
    const original = reading.original as unknown as CellCanvas;
    const cleaned = reading.cleaned as unknown as CellCanvas;
    expect(original.drawnSource).toBe(cellCanvas);
    expect(cleaned.drawnSource?.pixels[firstInk * 4]).toBe(0);
    expect(cellCanvas.pixels[firstInk * 4]).toBe(170);
    expect(reading.gray[firstInk]).toBe(170);

    const recognize = vi.fn()
      .mockResolvedValueOnce({ data: { text: '', confidence: 0 } })
      .mockResolvedValueOnce({ data: { text: '6.2 kN', confidence: 95 } });
    const worker = { recognize } as unknown as TesseractWorkerLike;
    const result = await readVerifiedTableCell(worker, reading, {
      id: 'r1c1', sourceRect: { x: 0, y: 0, width: 20, height: 16 }, status: 'unread', text: '',
    });
    expect(recognize).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      status: 'review-required', text: '', alternatives: ['6.2 kN'],
      evidence: { outcome: 'single', cleaned: { text: '6.2 kN' } },
    });
  });
});
