import { describe, expect, it } from 'vitest';
import type { OcrPageResult } from '../types';
import { createTesseractJsEngine } from '../engines/tesseractJsEngine';
import type { OcrEngine } from '../engines/ocrEngineContract';
import { createOcrEngineRegistry } from '../engines/ocrEngineRegistry';
import { mockOcrEngine } from '../engines/mockOcrEngine';
import {
  inferOcrRegionProfileId,
  inferWriterOutputModeFromRegion,
  OcrRegionRunCancelledError,
  OcrRegionRunnerError,
  runOcrRegion,
  runOcrRegionAndConvertToWriter,
} from '../ocrRegionRunner';
import { createOcrRegion } from '../ocrRegionModel';

describe('ocrRegionRunner', () => {
  it('infers profile and writer output mode from region mode', () => {
    expect(inferOcrRegionProfileId(makeRegion('table'))).toBe('table-heavy');
    expect(inferOcrRegionProfileId(makeRegion('metadata'))).toBe('engineering-drawing');
    expect(inferOcrRegionProfileId(makeRegion('text'))).toBe('region-only');

    expect(inferWriterOutputModeFromRegion(makeRegion('table'))).toBe('tableBox');
    expect(inferWriterOutputModeFromRegion(makeRegion('note'))).toBe('richNote');
    expect(inferWriterOutputModeFromRegion(makeRegion('review'))).toBe('reviewLabel');
    expect(inferWriterOutputModeFromRegion(makeRegion('text'))).toBe('richTextBox');
  });

  it('runs OCR region with mock engine and returns region result', async () => {
    const region = createOcrRegion({
      id: 'region-text',
      documentFingerprint: 'doc-region-run',
      pageIndex: 0,
      mode: 'text',
      bbox: {
        x: 60,
        y: 620,
        width: 420,
        height: 180,
      },
      now: '2026-01-01T00:00:00.000Z',
    });

    const result = await runOcrRegion({
      documentFingerprint: 'doc-region-run',
      region,
      page: {
        pageIndex: 0,
        imageBytes: new Uint8Array([1, 2, 3]),
        width: 595,
        height: 842,
      },
      engineId: 'mock',
    });

    expect(result.profile.id).toBe('region-only');
    expect(result.pageResult.status).toBe('success');
    expect(result.regionResult.text).toContain('Writer OCR Demo');
    expect(result.regionResult.blocks.length).toBeGreaterThan(0);
  });

  it('runs table OCR region and converts to Writer tableBox', async () => {
    const region = createOcrRegion({
      id: 'region-table',
      documentFingerprint: 'doc-region-table-run',
      pageIndex: 0,
      mode: 'table',
      bbox: {
        x: 60,
        y: 460,
        width: 420,
        height: 220,
      },
      now: '2026-01-01T00:00:00.000Z',
    });

    const result = await runOcrRegionAndConvertToWriter({
      documentFingerprint: 'doc-region-table-run',
      region,
      page: {
        pageIndex: 0,
        imageBytes: new Uint8Array([1, 2, 3]),
        width: 595,
        height: 842,
      },
      engineId: 'mock',
      writerOptions: {
        outputMode: 'tableBox',
        useFirstRowAsHeader: true,
      },
    });

    expect(result.run.profile.id).toBe('table-heavy');
    expect(result.writer.element?.type).toBe('tableBox');
    expect(result.writer.element?.tableData?.columns).toHaveLength(2);
    expect(result.writer.element?.tableData?.rows[0].cells[0].text).toBe('Pipe');
  });

  it('throws when engine is missing', async () => {
    const region = makeRegion('text');

    await expect(
      runOcrRegion({
        documentFingerprint: 'doc-missing-engine',
        region,
        page: {
          pageIndex: 0,
          imageBytes: new Uint8Array([1, 2, 3]),
          width: 595,
          height: 842,
        },
        engineId: 'missing',
        registry: createOcrEngineRegistry([]),
      }),
    ).rejects.toBeInstanceOf(OcrRegionRunnerError);
  });

  it('uses an explicitly available alternative and records the actual engine',async()=>{
    const bad:OcrEngine={...mockOcrEngine,id:'bad',async recognize(){throw new Error('worker unavailable');}};
    const alternative:OcrEngine={...mockOcrEngine,id:'alternative',async recognize(input){
      return {...await mockOcrEngine.recognize(input),engineId:'alternative'};
    }};
    const result=await runOcrRegion({documentFingerprint:'doc-region-runner',region:makeRegion('text'),
      page:{pageIndex:0,width:595,height:842,imageBytes:new Uint8Array([1])},engineId:'bad',
      registry:createOcrEngineRegistry([bad,alternative]),fallbackEngineIds:['alternative']});
    expect(result.documentResult.engineId).toBe('alternative');
    expect(result.diagnostics.some(d=>d.message.includes('worker unavailable'))).toBe(true);
  });

  it('throws when region is invalid', async () => {
    const region = createOcrRegion({
      id: 'region-invalid',
      documentFingerprint: 'doc-invalid',
      pageIndex: 0,
      mode: 'text',
      bbox: {
        x: 590,
        y: 800,
        width: 100,
        height: 100,
      },
    });

    await expect(
      runOcrRegion({
        documentFingerprint: 'doc-invalid',
        region,
        page: {
          pageIndex: 0,
          imageBytes: new Uint8Array([1, 2, 3]),
          width: 595,
          height: 842,
        },
        engineId: 'mock',
      }),
    ).rejects.toBeInstanceOf(OcrRegionRunnerError);
  });

  it('throws cancellation error when signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      runOcrRegion({
        documentFingerprint: 'doc-cancelled-region',
        region: makeRegion('text'),
        page: {
          pageIndex: 0,
          imageBytes: new Uint8Array([1, 2, 3]),
          width: 595,
          height: 842,
        },
        engineId: 'mock',
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(OcrRegionRunCancelledError);
  });

  it('passes cancellation to the underlying recognition engine', async () => {
    const controller = new AbortController();
    let observedSignal: AbortSignal | undefined;
    const engine: OcrEngine = {
      id: 'probe',
      label: 'Probe',
      supportsTables: false,
      supportsLayout: false,
      supportsSearchablePdf: false,
      async recognize(input) {
        observedSignal = input.abortSignal;
        controller.abort();
        return {
          documentFingerprint: input.documentFingerprint,
          createdAt: '2026-11-19T00:00:00Z',
          engineId: 'probe',
          profileId: input.profile.id,
          pages: [],
          diagnostics: [],
        };
      },
    };
    const registry = createOcrEngineRegistry([engine]);
    await expect(runOcrRegion({
      documentFingerprint: 'doc-region-runner',
      region: makeRegion('text'),
      page: {
        pageIndex: 0,
        imageBytes: new Uint8Array([1]),
        width: 595,
        height: 842,
      },
      registry,
      engineId: 'probe',
      signal: controller.signal,
    })).rejects.toBeInstanceOf(OcrRegionRunCancelledError);
    expect(observedSignal).toBe(controller.signal);
  });

  it('rejects the diagnostic from a Tesseract failure instead of returning an empty crop', async () => {
    const common = {
      documentFingerprint: 'doc-region-runner',
      region: makeRegion('text'),
      page: { pageIndex: 0, imageBytes: new Uint8Array([1]), width: 595, height: 842 },
      engineId: 'tesseract-js',
    };
    const engine = createTesseractJsEngine({
      imageSourceFactory: async () => ({ source: new Blob() }),
      recognizer: { async recognize() { throw new Error('Worker failed to load'); } },
    });
    const input = { ...common, registry: createOcrEngineRegistry([engine]) };
    await expect(runOcrRegion(input)).rejects.toThrow('Worker failed to load');
    await expect(runOcrRegionAndConvertToWriter({
      ...input, writerOptions: { outputMode: 'richTextBox' },
    })).rejects.toThrow('Worker failed to load');
  });

  it('returns a completed empty crop when recognition actually ran', async () => {
    const engine = createTesseractJsEngine({
      imageSourceFactory: async () => ({ source: new Blob() }),
      recognizer: { async recognize() { return { text: '', blocks: [] }; } },
    });
    const result = await runOcrRegion({
      documentFingerprint: 'doc-region-runner',
      region: makeRegion('text'),
      page: { pageIndex: 0, imageBytes: new Uint8Array([1]), width: 595, height: 842 },
      engineId: 'tesseract-js',
      registry: createOcrEngineRegistry([engine]),
    });
    expect(result.pageResult.status).toBe('success');
    expect(result.regionResult.text).toBe('');
    expect(result.regionResult.blocks).toHaveLength(0);
  });

  it.each(['failed', 'queued', 'running', 'skipped', 'partial'] as const)(
    'does not present a %s page without usable content as a completed empty crop',
    async (status: OcrPageResult['status']) => {
      const engine: OcrEngine = {
        ...mockOcrEngine,
        async recognize(input) {
          const doc = await mockOcrEngine.recognize(input);
          return { ...doc, pages: doc.pages.map((p) => ({
            ...p, status, blocks: [], lines: [], words: [], diagnostics: [],
          })) };
        },
      };
      await expect(runOcrRegion({
        documentFingerprint: 'doc-region-runner',
        region: makeRegion('text'),
        page: { pageIndex: 0, imageBytes: new Uint8Array([1]), width: 595, height: 842 },
        engineId: 'mock',
        registry: createOcrEngineRegistry([engine]),
      })).rejects.toBeInstanceOf(OcrRegionRunnerError);
    },
  );

  it('reports missing page result from custom engine', async () => {
    const emptyEngine: OcrEngine = {
      id: 'empty',
      label: 'Empty engine',
      supportsTables: false,
      supportsLayout: false,
      supportsSearchablePdf: false,
      async recognize(input) {
        return {
          documentFingerprint: input.documentFingerprint,
          createdAt: '2026-01-01T00:00:00.000Z',
          engineId: 'empty',
          profileId: input.profile.id,
          pages: [],
          diagnostics: [],
        };
      },
    };

    const registry = createOcrEngineRegistry([
      mockOcrEngine,
      emptyEngine,
    ]);

    await expect(
      runOcrRegion({
        documentFingerprint: 'doc-empty-engine',
        region: makeRegion('text'),
        page: {
          pageIndex: 0,
          imageBytes: new Uint8Array([1, 2, 3]),
          width: 595,
          height: 842,
        },
        engineId: 'empty',
        registry,
      }),
    ).rejects.toThrow('OCR engine returned no result');
  });
});

function makeRegion(mode: 'text' | 'table' | 'note' | 'review' | 'metadata') {
  return createOcrRegion({
    id: `region-${mode}`,
    documentFingerprint: 'doc-region-runner',
    pageIndex: 0,
    mode,
    bbox: {
      x: 60,
      y: 620,
      width: 420,
      height: 180,
    },
    now: '2026-01-01T00:00:00.000Z',
  });
}
