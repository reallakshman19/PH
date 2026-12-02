import { describe, expect, it, vi } from 'vitest';
import { classifyOcrPageCoverageOutcome } from '../ocrCoverage';
import { mergeMixedOcrPage } from '../ocrMixedPageResult';
import { maskOutsidePaintedImages, readPaintedImageBoxes } from '../ocrMixedRasterMask';
import { runOcrJob } from '../ocrJobRunner';
import type { OcrPageResult, OcrWord } from '../types';

const nativeWord = word('original', 'CAD-427A', 12);
function word(id: string, text: string, x: number): OcrWord {
  return { id, text, normalizedText: text.toLowerCase(), pageIndex: 0, confidence: 1, bbox: { x, y: 20, width: 36, height: 12 }, lineId: id, blockId: id };
}
function page(words: OcrWord[], status: OcrPageResult['status'] = 'success'): OcrPageResult {
  return {
    status, pageIndex: 0, pageNumber: 1, geometryProvenance: 'pdf-user-space-v2',
    words, lines: words.map((w) => ({
      id: w.id, wordIds: [w.id], bbox: w.bbox, text: w.text, pageIndex: 0, confidence: 1,
    })),
    blocks: words.map((w) => ({ type: 'paragraph', id: w.id, rect: w.bbox, text: w.text, wordIds: [w.id], lineIds: [w.id] })),
  };
}

describe('mixed native/raster OCR', () => {
  it('keeps exact native text, drops a colocated misread, and retains a repeated tag elsewhere', () => {
    const merged = mergeMixedOcrPage(page([nativeWord]), page([
      word('duplicate', 'CAD-4274', 13),
      word('other-location', 'CAD-427A', 220),
      word('image', 'VALVE', 300),
    ]));
    expect(merged.words?.map(({ id, text, source }) => [id, text, source])).toEqual([
      ['original', 'CAD-427A', 'native-pdf'],
      ['other-location', 'CAD-427A', undefined],
      ['image', 'VALVE', undefined],
    ]);
    expect(merged.lines?.map((l) => l.id)).not.toContain('duplicate');
    expect(merged.blocks.map((b) => b.id)).not.toContain('duplicate');
  });

  it('marks an unreadable image partial without losing usable native words', () => {
    const merged = mergeMixedOcrPage(page([nativeWord]), page([], 'skipped'));
    expect(merged.status).toBe('partial');
    expect(merged.words?.[0]).toMatchObject({ text: 'CAD-427A', source: 'native-pdf' });
    expect(classifyOcrPageCoverageOutcome({ pageIndex: 0, page: merged })).toMatchObject({ status: 'failed', usableOutput: true });
  });

  it('queues mixed sheets even with long native text and bypasses reconciliation in Force OCR', async () => {
    const scan = page([word('image', 'VALVE', 300)]);
    const recognize = vi.fn(async () => ({
      documentFingerprint: 'sheet', pages: [scan], createdAt: '', engineId: 'test', profileId: 'clean-scan' as const, diagnostics: [],
    }));
    const input = {
      id: 'mixed', documentFingerprint: 'sheet', engineId: 'test',
      registry: { listEngines: () => [], getEngine: () => ({
        id: 'test', label: 'Test', recognize, supportsTables: false, supportsLayout: false, supportsSearchablePdf: true,
      }) },
      pages: [{ pageIndex: 0, width: 600, height: 800, embeddedTextLength: 160, imageBytes: new Uint8Array(1), nativePageResult: {
        ...page([nativeWord]), pageType: 'mixed' as const,
      } }],
    };
    const mixed = await runOcrJob(input);
    const forced = await runOcrJob({ ...input, forceOcr: true });
    expect(recognize).toHaveBeenCalledTimes(2);
    expect(mixed.result.pages[0].words?.map((w) => w.text)).toEqual(['CAD-427A', 'VALVE']);
    expect(forced.result.pages[0].words?.map((w) => w.text)).toEqual(['VALVE']);
  });

  it('requires an exact image-count match, handles rotated corners, and masks outside image unions', () => {
    const corners = new Float32Array([.25, .25, .5, .25, .25, .75]);
    expect(readPaintedImageBoxes(corners, 2, 120, 100)).toBeNull();
    expect(readPaintedImageBoxes(corners, 1, 120, 100)).toEqual([
      { x: 28, y: 23, width: 34, height: 54 },
    ]);
    const fillRect = vi.fn();
    maskOutsidePaintedImages(
      { save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), fillRect } as unknown as CanvasRenderingContext2D,
      100, 80, [{ x: 10, y: 20, width: 40, height: 60 }, { x: 30, y: 20, width: 40, height: 60 }],
    );
    expect(fillRect.mock.calls).toEqual([[0, 0, 100, 20], [0, 20, 10, 60], [70, 20, 30, 60]]);
  });
});
