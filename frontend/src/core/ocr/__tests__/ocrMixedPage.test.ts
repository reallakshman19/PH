import { describe, expect, it, vi } from 'vitest';
import { classifyOcrPageCoverageOutcome } from '../ocrCoverage';
import { mergeMixedOcrPage } from '../ocrMixedPageResult';
import { maskOutsidePaintedImages, readPaintedImageBoxes } from '../ocrMixedRasterMask';
import { runOcrJob } from '../ocrJobRunner';
import { ocrLinesToTextItems, ocrWordsToTextItems } from '../ocrSearchablePdfExport';
import type { OcrPageResult, OcrTableBlock, OcrWord } from '../types';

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
    expect(merged.unlocatedText).toEqual(['Overlapping OCR alternative: CAD-4274 (native: CAD-427A)']);
  });

  it('preserves table cells and removes only dangling scan references in a mixed page', () => {
    const native = {
      ...word('native-label', 'CAD-427A', 96),
      bbox: { x: 96, y: 20, width: 8, height: 12 },
    };
    const duplicate = { ...native, id: 'duplicate', lineId: 'duplicate' };
    const left = word('left', 'LEFT', 20);
    const boundary = {
      ...word('boundary', 'NEIGHBOR', 95),
      bbox: { x: 95, y: 20, width: 10, height: 12 },
    };
    const right = word('right', 'RIGHT', 110);
    const paragraph = word('paragraph', 'PARAGRAPH', 40);
    const table: OcrTableBlock = {
      id: 'mixed-table',
      type: 'table',
      rect: { x: 0, y: 0, width: 200, height: 40 },
      text: 'CAD-427A LEFT EMBEDDED\tRIGHT NEIGHBOR',
      wordIds: [duplicate.id, left.id, boundary.id, right.id],
      lineIds: [duplicate.id, left.id, boundary.id, right.id],
      rows: [{
        id: 'row',
        cells: [{
          id: 'left-cell',
          text: 'CAD-427A LEFT EMBEDDED',
          confidence: 94,
          bbox: { x: 0, y: 0, width: 100, height: 40 },
        }, {
          id: 'right-cell',
          text: 'RIGHT NEIGHBOR',
          confidence: 92,
          bbox: { x: 100, y: 0, width: 100, height: 40 },
        }],
      }],
    };
    const scan = page([duplicate, left, boundary, right, paragraph]);
    const merged = mergeMixedOcrPage(page([native]), {
      ...scan,
      blocks: [table, ...scan.blocks.filter(({ id }) => id === paragraph.id)],
    });

    expect(merged.blocks.find(({ id }) => id === table.id)).toEqual({
      ...table,
      wordIds: [left.id, boundary.id, right.id],
      lineIds: [left.id, boundary.id, right.id],
    });
    expect(merged.words?.map(({ id }) => id)).toEqual([
      native.id, left.id, boundary.id, right.id, paragraph.id,
    ]);
    const searchableIds = [left.id, boundary.id, right.id, paragraph.id];
    expect(ocrWordsToTextItems(merged).map(({ id }) => id)).toEqual(searchableIds);
    expect(ocrLinesToTextItems(merged).map(({ id }) => id)).toEqual(searchableIds);
  });

  it('never imports positioned or unlocated readings from a foreign physical page', () => {
    const foreign = { ...page([word('wrong', 'WRONG PAGE', 300)]), pageIndex: 4, pageNumber: 5,
      unlocatedText: ['WRONG UNLOCATED'] };
    const merged = mergeMixedOcrPage(page([nativeWord]), foreign);
    expect(merged.status).toBe('partial');
    expect(merged.words?.map(w => w.text)).toEqual(['CAD-427A']);
    expect(merged.unlocatedText).toBeUndefined();
    expect(merged.diagnostics?.some(d => d.message.includes('different physical page'))).toBe(true);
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
