import { beforeEach, describe, expect, it, vi } from 'vitest';
import { preferPhotoCandidate, recognizePhotographedPage } from '../tesseractPhotoLayout';
import { prepareOcrPhoto } from '../../preprocessing/ocrPhotoClient';
import type { TesseractRecognizeData, TesseractTextNode } from '../tesseractJsEngine';

vi.mock('../../preprocessing/ocrPhotoClient', () => ({ prepareOcrPhoto: vi.fn() }));

const words = (values: string[], y = 0, confidence = 98, x = 0): TesseractTextNode[] =>
  values.map((text, i) => ({ text, confidence, bbox: { x0: x + i * 30, x1: x + i * 30 + 20, y0: y + 10, y1: y + 30 } }));

const lines = (data: TesseractRecognizeData) => (data.blocks ?? []).flatMap(block => block.lines ?? []);
const allWords = (data: TesseractRecognizeData) => lines(data).flatMap(line => line.words ?? []);
const result = (words: TesseractTextNode[]): TesseractRecognizeData => ({
  blocks: words.length ? [{ lines: [{ words, text: words.map(n => n.text).join(' ') }] }] : [],
});

describe('photo OCR candidate selection', () => {
  beforeEach(() => vi.resetAllMocks());

  it('admits grounded recovery but refuses additional words instead of trusted anchors', () => {
    const primary = words(['marked', 'pipe', 'scan', 'order', 'review']);
    expect(preferPhotoCandidate(primary, words(['marked', 'pipe', 'scan', 'order', 'review', 'recovered']))).toBe(true);
    expect(preferPhotoCandidate(primary, words(['different', 'lines', 'made', 'from', 'noise', 'several', 'extra']))).toBe(false);
    expect(preferPhotoCandidate(primary, words(['marked', 'pipe', 'scan', 'order', 'review', 'recovered'], 100))).toBe(false);
    expect(preferPhotoCandidate(primary, words(['marked', 'pipe', 'scan', 'order', 'review', 'recovered'], 0, 22))).toBe(false);
  });

  it('runs two non-overlapping crops, retaining recovered columns in source coordinates', async () => {
    vi.mocked(prepareOcrPhoto).mockResolvedValue({ original: [
      { left: 0, top: 0, width: 250, height: 650, mode: '3' },
      { left: 250, top: 0, width: 250, height: 650, mode: '3' },
    ] });
    const source = words(['marked', 'pipe', 'scan', 'order', 'review']);
    const primary = result(source);
    const right = words(['right', 'column', 'recovered'], 0, 98, 300);
    const recognize = vi.fn().mockResolvedValueOnce({ data: primary }).mockResolvedValueOnce({ data: result(right) });
    const worker = { recognize, setParameters: vi.fn().mockResolvedValue(undefined), terminate: vi.fn().mockResolvedValue(undefined) };
    const input = {
      primary, worker, image: new Uint8Array([1]), preserveSpaces: true,
      page: { imageBytes: new Uint8Array([1]), rasterWidth: 500, rasterHeight: 650, pageIndex: 0, width: 200, height: 260 },
      collectWords: allWords, collectLines: lines,
    };
    const output = await recognizePhotographedPage(input);
    expect(output.photoLayout).toBe('regions');
    expect(allWords(output)).toEqual([...source, ...right]);
    expect(recognize.mock.calls.map(([, opts]) => opts.rectangle)).toEqual([
      { left: 0, top: 0, width: 250, height: 650 }, { left: 250, top: 0, width: 250, height: 650 },
    ]);

    // A relative-box engine response is not safe to write into the original PDF.
    recognize.mockResolvedValueOnce({ data: primary }).mockResolvedValueOnce({ data: result(words(['right', 'column', 'recovered'])) });
    expect(allWords(await recognizePhotographedPage(input))).toEqual(source);
  });
});
