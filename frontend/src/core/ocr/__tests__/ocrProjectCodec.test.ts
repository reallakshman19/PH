import { newChartDraft } from '../../chart/manualChart';
import { batchSamples,wideBatchCsv } from '../../chart/chartBatch';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { WRITER_PROJECT_MEMBER_PROFILE_V1 } from '../../admission/zip/writerProjectMemberProfile';
import type { WriterElementV2 } from '../../writer-v2/types';
import { getOcrProfile } from '../ocrProfiles';
import { mockOcrEngine } from '../engines/mockOcrEngine';
import { createOcrCorrection } from '../ocrCorrections';
import { createOcrRegion, updateOcrRegionImageCleanup } from '../ocrRegionModel';
import {
  createOcrWriterInsertionCandidate,
  createOcrWriterInsertionQueue,
} from '../ocrWriterInsertion';
import {
  createOcrProjectPayload,
  OCR_PROJECT_MANIFEST_PATH,
  readOcrProjectPayloadFromZip,
  validateOcrProjectPayload,
  writeOcrProjectPayloadToZip,
} from '../ocrProjectCodec';

describe('ocrProjectCodec', () => {
  it('retains chart geometry, multipliers and batch values across two ZIP cycles',async()=>{
    const draft=newChartDraft();
    draft.x={label:'Bending moment (ft-lb)',scale:'linear',multiplier:1000,anchors:[{point:{x:0,y:1},value:'0'},{point:{x:1,y:1},value:'100'}]};
    draft.y={label:'Bore pressure (psi)',scale:'linear',multiplier:1000,anchors:[{point:{x:0,y:1},value:'0'},{point:{x:0,y:0},value:'10'}]};
    draft.extraction={rasters:[{id:'raster-A',name:'A',source:'raster',color:'#000000',segments:[{kind:'line',a:{x:0,y:.2},b:{x:.6,y:.8},estimated:true}]}],bridgeGaps:false};
    draft.samples=batchSamples(draft,draft.extraction.rasters!,'x',[10000,30000,90000],'left','batch');
    const expected=wideBatchCsv(draft);
    let payload=createOcrProjectPayload({documentFingerprint:'chart-project',regions:[{...makeRegion('chart-project'),chartDraft:draft}]});
    for(let i=0;i<2;i++){
      const zip=new JSZip();await writeOcrProjectPayloadToZip(zip,payload);
      const read=await readOcrProjectPayloadFromZip(await JSZip.loadAsync(await zip.generateAsync({type:'uint8array'})));
      expect(read?.regions[0].chartDraft).toEqual(draft);
      expect(wideBatchCsv(read!.regions[0].chartDraft!)).toBe(expected);
      payload=read!;
    }
  });

  it('creates valid OCR project payload', async () => {
    const result = await createMockOcrResult();

    const payload = createOcrProjectPayload({
      documentFingerprint: 'doc-ocr-project',
      result,
      corrections: [makeCorrection()],
      regions: [makeRegion()],
      writerInsertionQueue: createOcrWriterInsertionQueue([
        createOcrWriterInsertionCandidate({
          source: 'ocrRegion',
          element: makeWriterElement(),
        }),
      ]),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });

    expect(payload.manifest.schema).toBe('pdf-hub-ocr-project');
    expect(payload.manifest.schemaVersion).toBe(1);
    expect(payload.manifest.documentFingerprint).toBe('doc-ocr-project');
    expect(payload.manifest.counts.pages).toBe(1);
    expect(payload.manifest.counts.corrections).toBe(1);
    expect(payload.manifest.counts.regions).toBe(1);
    expect(payload.manifest.counts.writerInsertionCandidates).toBe(1);

    const validation = validateOcrProjectPayload(payload);

    expect(validation.valid).toBe(true);
  });

  it('normalizes nested document fingerprints', async () => {
    const result = await createMockOcrResult();

    const payload = createOcrProjectPayload({
      documentFingerprint: 'normalized-doc',
      result: {
        ...result,
        documentFingerprint: 'old-doc',
      },
      corrections: [
        {
          ...makeCorrection(),
          documentFingerprint: 'old-doc',
        },
      ],
      regions: [
        {
          ...makeRegion(),
          documentFingerprint: 'old-doc',
        },
      ],
      writerInsertionQueue: createOcrWriterInsertionQueue([
        createOcrWriterInsertionCandidate({
          source: 'ocrRegion',
          element: {
            ...makeWriterElement(),
            documentFingerprint: 'old-doc',
          },
        }),
      ]),
    });

    expect(payload.result?.documentFingerprint).toBe('normalized-doc');
    expect(payload.corrections[0].documentFingerprint).toBe('normalized-doc');
    expect(payload.regions[0].documentFingerprint).toBe('normalized-doc');
    expect(payload.writerInsertionQueue.candidates[0].element.documentFingerprint).toBe('normalized-doc');
  });

  it('writes and reads OCR payload from ZIP', async () => {
    const payload = createOcrProjectPayload({
      documentFingerprint: 'doc-ocr-zip',
      result: await createMockOcrResult('doc-ocr-zip'),
      corrections: [
        makeCorrection('doc-ocr-zip'),
      ],
      regions: [
        makeRegion('doc-ocr-zip'),
      ],
      writerInsertionQueue: createOcrWriterInsertionQueue([
        createOcrWriterInsertionCandidate({
          source: 'ocrRegion',
          element: makeWriterElement('doc-ocr-zip'),
        }),
      ]),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });

    const zip = new JSZip();

    await writeOcrProjectPayloadToZip(zip, payload);

    expect(zip.file(OCR_PROJECT_MANIFEST_PATH)).toBeTruthy();
    expect(zip.file('ocr/result.json')).toBeTruthy();
    expect(zip.file('ocr/corrections.json')).toBeTruthy();
    expect(zip.file('ocr/regions.json')).toBeTruthy();
    expect(zip.file('ocr/writer-insertion-queue.json')).toBeTruthy();
    expect(
      Object.values(zip.files)
        .filter((entry) => !entry.dir)
        .map((entry) => entry.name),
    ).toEqual(WRITER_PROJECT_MEMBER_PROFILE_V1.ocrCompatibilityFiles);

    const bytes = await zip.generateAsync({
      type: 'uint8array',
    });

    const importedZip = await JSZip.loadAsync(bytes);
    const imported = await readOcrProjectPayloadFromZip(importedZip);

    expect(imported).not.toBeNull();
    expect(imported?.manifest.documentFingerprint).toBe('doc-ocr-zip');
    expect(imported?.result?.pages).toHaveLength(1);
    expect(imported?.corrections).toHaveLength(1);
    expect(imported?.regions).toHaveLength(1);
    expect(imported?.writerInsertionQueue.candidates).toHaveLength(1);
  });

  it('keeps independent cleanup settings on saved regions and accepts older regions without one', async () => {
    const doc = 'doc-area-cleanup';
    const defaultRegion = makeRegion(doc);
    const originalPixels = updateOcrRegionImageCleanup({ ...defaultRegion, id: 'area-original' }, 'none');
    const pageSettings = updateOcrRegionImageCleanup({ ...defaultRegion, id: 'area-inherit' }, 'page-settings');
    const resetArea = updateOcrRegionImageCleanup({ ...pageSettings, id: 'area-reset' }, undefined);
    const payload = createOcrProjectPayload({
      documentFingerprint: doc,
      regions: [originalPixels, pageSettings, defaultRegion, resetArea],
    });
    const zip = new JSZip();
    await writeOcrProjectPayloadToZip(zip, payload);
    const reopened = await readOcrProjectPayloadFromZip(zip);
    expect(reopened?.regions).toEqual([originalPixels, pageSettings, defaultRegion, resetArea]);

    const invalidRegions = [{ ...originalPixels, imageCleanup: 'unknown-cleanup' }];
    zip.file('ocr/regions.json', JSON.stringify(invalidRegions));
    await expect(readOcrProjectPayloadFromZip(zip)).rejects.toThrow('Invalid image cleanup for OCR region: area-original');
  });

  it('preserves legacy ambiguous region coordinates without inventing provenance, while retaining v2 capture tags', async () => {
    const legacy = makeRegion('doc-custody');
    const verified = {
      ...makeRegion('doc-custody'),
      id: 'region-verified-v2',
      geometryProvenance: 'pdf-user-space-v2' as const,
    };
    const payload = createOcrProjectPayload({
      documentFingerprint: 'doc-custody',
      regions: [legacy, verified],
      corrections: [makeCorrection('doc-custody')],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });

    const zip = new JSZip();
    await writeOcrProjectPayloadToZip(zip, payload);
    const rawSavedRegions = JSON.parse(await zip.file('ocr/regions.json')!.async('text'));
    expect(rawSavedRegions[0].geometryProvenance).toBeUndefined();
    expect(rawSavedRegions[1].geometryProvenance).toBe('pdf-user-space-v2');

    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const reopened = await readOcrProjectPayloadFromZip(await JSZip.loadAsync(bytes));
    expect(reopened?.manifest.schemaVersion).toBe(1);
    expect(reopened?.regions[0].bbox).toEqual(legacy.bbox);
    expect(reopened?.regions[0].geometryProvenance).toBeUndefined();
    expect(reopened?.regions[1].geometryProvenance).toBe('pdf-user-space-v2');
    expect(reopened?.corrections).toHaveLength(1);

    // A second export/reopen must not "upgrade" an older opposite-origin bbox.
    const again = new JSZip();
    await writeOcrProjectPayloadToZip(again, reopened!);
    const second = await readOcrProjectPayloadFromZip(
      await JSZip.loadAsync(await again.generateAsync({ type: 'uint8array' })),
    );
    expect(second?.regions[0].bbox).toEqual(legacy.bbox);
    expect(second?.regions[0].geometryProvenance).toBeUndefined();
    expect(second?.regions[1].geometryProvenance).toBe('pdf-user-space-v2');
  });

  it('detaches foreign OCR records on archive read without rewriting their source', async () => {
    const doc = 'actual-source';
    const payload = createOcrProjectPayload({ documentFingerprint: doc,
      regions: [makeRegion(doc)], corrections: [makeCorrection(doc)] });
    const zip = new JSZip();
    await writeOcrProjectPayloadToZip(zip, payload);
    const foreign = { ...makeRegion('foreign-source'), id: 'foreign-region' };
    zip.file('ocr/regions.json', JSON.stringify([...payload.regions, foreign]));
    zip.file('ocr/corrections.json', JSON.stringify([makeCorrection('foreign-source')]));
    const reopened = await readOcrProjectPayloadFromZip(zip);
    expect(reopened?.regions).toEqual(payload.regions);
    expect(reopened?.corrections).toEqual([]);
    expect(reopened?.manifest.counts.regions).toBe(1);
    expect(reopened?.admissionNotice).toContain('Foreign source');
    expect(JSON.parse(await zip.file('ocr/regions.json')!.async('text'))[1].documentFingerprint).toBe('foreign-source');
  });

  it('checks foreign insertion ownership independently of valid marked regions', async () => {
    const doc = 'same-source';
    const payload = createOcrProjectPayload({ documentFingerprint: doc, regions: [makeRegion(doc)],
      writerInsertionQueue: createOcrWriterInsertionQueue([createOcrWriterInsertionCandidate({
        source: 'ocrRegion', element: makeWriterElement(doc),
      })]) });
    const zip = new JSZip();
    await writeOcrProjectPayloadToZip(zip, payload);
    const queue = payload.writerInsertionQueue;
    const foreign = {...queue.candidates[0], id: 'foreign-insertion',
      element: {...queue.candidates[0].element, documentFingerprint: 'different-source'}};
    zip.file('ocr/writer-insertion-queue.json', JSON.stringify({candidates:[...queue.candidates, foreign]}));
    const reopened = await readOcrProjectPayloadFromZip(zip);
    expect(reopened?.regions).toEqual(payload.regions);
    expect(reopened?.writerInsertionQueue.candidates).toEqual(queue.candidates);
    expect(reopened?.manifest.counts.writerInsertionCandidates).toBe(1);
    expect(reopened?.admissionNotice).toContain('Foreign source');
  });

  it('returns null when ZIP has no OCR manifest', async () => {
    const zip = new JSZip();

    zip.file('manifest.json', JSON.stringify({ schema: 'pdf-hub-project' }));

    const payload = await readOcrProjectPayloadFromZip(zip);

    expect(payload).toBeNull();
  });

  it('rejects invalid OCR schema', () => {
    const payload = createOcrProjectPayload({
      documentFingerprint: 'doc-invalid',
    });

    const invalid = {
      ...payload,
      manifest: {
        ...payload.manifest,
        schema: 'bad-schema' as 'pdf-hub-ocr-project',
      },
    };

    const validation = validateOcrProjectPayload(invalid);

    expect(validation.valid).toBe(false);
    expect(validation.diagnostics.some((item) => item.code === 'INVALID_OCR_PROJECT_SCHEMA')).toBe(true);
  });

  it('round-trips additive coverage metadata through project ZIP without persisting raster bytes', async () => {
    const result = await createMockOcrResult('doc-cov-zip');
    result.coverage = {
      schemaVersion: 1,
      documentFingerprint: 'doc-cov-zip',
      scope: 'selected',
      requestedPageIndexes: [0],
      verified: true,
      outcomes: [
        { pageIndex: 0, pageNumber: 1, status: 'completed', sourceKind: 'ocr', usableOutput: true },
      ],
      counts: {
        requested: 1,
        completed: 1,
        blank: 0,
        failed: 0,
        timedOut: 0,
        cancelled: 0,
        pending: 0,
        incomplete: 0,
        usable: 1,
      },
      terminalState: 'completed',
    };

    const payload = createOcrProjectPayload({
      documentFingerprint: 'doc-cov-zip',
      result,
      corrections: [],
      regions: [],
      writerInsertionQueue: createOcrWriterInsertionQueue([]),
    });

    const zip = new JSZip();
    await writeOcrProjectPayloadToZip(zip, payload);
    const restored = await readOcrProjectPayloadFromZip(zip);

    expect(restored?.result?.coverage?.scope).toBe('selected');
    expect(restored?.result?.coverage?.verified).toBe(true);
    const serialized = JSON.stringify(restored);
    expect(serialized).not.toContain('imageBytes');
  });

  it('round-trips scale-1 viewportTransform cleanly through ZIP save and restore', async () => {
    const baseResult = await createMockOcrResult('doc-ocr-vp');
    const payload = createOcrProjectPayload({
      documentFingerprint: 'doc-ocr-vp',
      result: {
        ...baseResult,
        pages: baseResult.pages.map((page) => ({
          ...page,
          geometryProvenance: 'pdf-user-space-v2',
          viewportTransform: [0, 1, 1, 0, -100, -70],
        })),
      },
      corrections: [],
      regions: [],
      writerInsertionQueue: createOcrWriterInsertionQueue([]),
    });

    const zip = new JSZip();
    await writeOcrProjectPayloadToZip(zip, payload);
    const restored = await readOcrProjectPayloadFromZip(zip);

    expect(restored?.result?.pages[0]?.viewportTransform).toEqual([0, 1, 1, 0, -100, -70]);
    expect(restored?.result?.pages[0]?.geometryProvenance).toBe('pdf-user-space-v2');
  });

  it('round-trips Phase 5 exportMark, confirmed LaTeX state, PageId, and PDF geometry through project ZIP', async () => {
    const result = await createMockOcrResult('doc-ocr-p5-zip');
    const markedEquation = createOcrRegion({
      id: 'reg-eq-zip',
      geometryProvenance: 'pdf-user-space-v2',
      documentFingerprint: 'doc-ocr-p5-zip',
      pageId: 'pg-stable-1',
      pageIndex: 0,
      mode: 'review',
      exportMark: 'equation',
      reviewedLatex: 'G=6.67\\times10^{-11}\\ \\mathrm{N\\,m^2/kg^2}',
      latexConfirmed: true,
      latexConfirmedAt: '2026-11-28T10:00:00.000Z',
      bbox: { x: 84, y: 412, width: 260, height: 48 },
      now: '2026-11-28T09:59:00.000Z',
    });
    const markedFigure = createOcrRegion({
      id: 'reg-fig-zip',
      geometryProvenance: 'pdf-user-space-v2',
      documentFingerprint: 'doc-ocr-p5-zip',
      pageId: 'pg-stable-1',
      pageIndex: 0,
      mode: 'review',
      exportMark: 'figure',
      bbox: { x: 50, y: 200, width: 180, height: 150 },
      now: '2026-11-28T09:59:00.000Z',
    });

    const payload = createOcrProjectPayload({
      documentFingerprint: 'doc-ocr-p5-zip',
      result,
      corrections: [],
      regions: [markedEquation, markedFigure],
      writerInsertionQueue: createOcrWriterInsertionQueue([]),
    });

    const zip = new JSZip();
    await writeOcrProjectPayloadToZip(zip, payload);
    const restored = await readOcrProjectPayloadFromZip(zip);

    expect(restored?.regions).toHaveLength(2);
    const restoredEq = restored?.regions.find((r) => r.id === 'reg-eq-zip');
    const restoredFig = restored?.regions.find((r) => r.id === 'reg-fig-zip');
    expect(restoredEq?.exportMark).toBe('equation');
    expect(restoredEq?.reviewedLatex).toBe('G=6.67\\times10^{-11}\\ \\mathrm{N\\,m^2/kg^2}');
    expect(restoredEq?.latexConfirmed).toBe(true);
    expect(restoredEq?.latexConfirmedAt).toBe('2026-11-28T10:00:00.000Z');
    expect(restoredEq?.pageId).toBe('pg-stable-1');
    expect(restoredEq?.geometryProvenance).toBe('pdf-user-space-v2');
    expect(restoredEq?.bbox).toEqual({ x: 84, y: 412, width: 260, height: 48 });
    expect(restoredFig?.exportMark).toBe('figure');
    expect(restoredFig?.latexConfirmed).toBeUndefined();
  });
});

async function createMockOcrResult(documentFingerprint = 'doc-ocr-project') {
  return mockOcrEngine.recognize({
    documentFingerprint,
    profile: getOcrProfile('clean-scan'),
    pages: [
      {
        pageIndex: 0,
        imageBytes: new Uint8Array([1, 2, 3]),
        width: 595,
        height: 842,
      },
    ],
  });
}

function makeCorrection(documentFingerprint = 'doc-ocr-project') {
  return createOcrCorrection({
    id: 'correction-1',
    documentFingerprint,
    pageIndex: 0,
    targetId: 'word-1',
    targetType: 'word',
    originalText: 'P1pe',
    correctedText: 'Pipe',
    bbox: {
      x: 72,
      y: 680,
      width: 30,
      height: 14,
    },
    now: '2026-01-01T00:00:00.000Z',
  });
}

function makeRegion(documentFingerprint = 'doc-ocr-project') {
  return createOcrRegion({
    id: 'region-1',
    documentFingerprint,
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
}

function makeWriterElement(documentFingerprint = 'doc-ocr-project'): WriterElementV2 {
  return {
    id: 'ocr-text-1',
    documentFingerprint,
    pageIndex: 0,
    type: 'richTextBox',
    rect: {
      x: 72,
      y: 640,
      width: 220,
      height: 80,
    },
    plainText: 'OCR text',
    style: {
      zIndex: 10,
      fontFamily: 'Aptos',
      fontSize: 11,
      textColor: '#111827',
      backgroundColor: 'transparent',
      borderColor: 'transparent',
      borderWidth: 0,
      padding: 4,
      opacity: 1,
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    locked: false,
    hidden: false,
  };
}
