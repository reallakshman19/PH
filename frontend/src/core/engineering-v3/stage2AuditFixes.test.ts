import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PDFPageProxy } from 'pdfjs-dist';
import type { CadHarvestedPath } from '../cad-geometry/types';
import { PdfRendererAdapter } from '../../adapters/pdf-renderer/PdfRendererAdapter';
import * as rasterClient from '../raster-vectorize/rasterVectorizeClient';
import type { OcrPageResult } from '../ocr/types';
import type { RecognitionGroup, SourceRegion } from '../engineering-workspace/sourceRegions';
import { profileForRegion, type AcquiredRegion, type Route } from './contracts';
import { createEditSession, dispatchEngineering, editableRoutes } from './editing';
import { projectUnifiedCad } from './unifiedCad';
import { extractSymbolTemplate } from './symbolTemplates';
import { recognizeComponents } from './components';
import { reconstructTopology } from './topology';
import { reconstructRegion } from './reconstruct';
import { resolveRegionProfile } from './regionProfile';
import {
  buildAcquisitionCacheKey,
  clearRegionDispatcherCaches,
  dispatchRegionRecognition,
} from './regionDispatcher';
import { draftNativePath } from '../engineering-canvas/nativePaths';

function linePath(id: string, x1: number, y1: number, x2: number, y2: number, strokeWidth = 3, layerName?: string): CadHarvestedPath {
  return {
    id,
    strokeWidth,
    paintingOp: 'stroke',
    ...(layerName ? { layerName } : {}),
    subpaths: [{
      isClosed: false,
      points: [{ x: x1, y: y1 }, { x: x2, y: y2 }],
      operations: [{ type: 'move', point: { x: x1, y: y1 } }, { type: 'line', point: { x: x2, y: y2 } }],
    }],
  };
}

function makeRegion(id: string, x: number, y: number, w = 100, h = 100, recognition?: SourceRegion['recognition']): SourceRegion {
  return { id, name: id, pageNumber: 1, view: 'plan', scale: 'nts', lines: 'centerline', rect: { x, y, width: w, height: h }, ...(recognition ? { recognition } : {}) };
}

function makeFakePage(): PDFPageProxy {
  return {
    pageNumber: 1,
    getViewport: () => ({ width: 500, height: 500, transform: [1, 0, 0, -1, 0, 500] }),
  } as unknown as PDFPageProxy;
}

describe('Stage 2 audit defect regressions (F1, F2, F6, IR-206, IR-207)', () => {
  beforeEach(() => {
    clearRegionDispatcherCaches();
    vi.restoreAllMocks();
  });

  it('F1a: isolates acquisition caches across regions and prevents OCR/raster cross-contamination', async () => {
    const r1 = makeRegion('r1', 0, 0, 100, 100, { purpose: 'piping', source: 'auto' });
    const r2 = makeRegion('r2', 200, 200, 100, 100, { purpose: 'piping', source: 'auto' });
    const p1 = resolveRegionProfile(r1);
    const p2 = resolveRegionProfile(r2);
    const ocrPage: OcrPageResult = {
      pageIndex: 0,
      pageNumber: 1,
      status: 'success',
      geometryProvenance: 'pdf-user-space-v2',
      pageType: 'scanned',
      orientationDeg: 0,
      languageHints: ['eng'],
      width: 500,
      height: 500,
      words: [{
        id: 'w1',
        pageIndex: 0,
        text: 'ONLY_R1',
        normalizedText: 'ONLY_R1',
        confidence: 0.9,
        bbox: { x: 10, y: 470, width: 30, height: 10 },
      }],
      lines: [],
      blocks: [],
      diagnostics: [],
    };
    const k1 = buildAcquisitionCacheKey({ documentId: 'doc-f1', revisionId: 'rev-1', region: r1, ocrPage }, p1);
    const correctedOcr = { ...ocrPage, words: (ocrPage.words ?? []).map(word => ({ ...word, text: 'CORRECTED', normalizedText: 'CORRECTED' })) };
    expect(buildAcquisitionCacheKey({ documentId: 'doc-f1', revisionId: 'rev-1', region: r1, ocrPage: correctedOcr }, p1)).not.toBe(k1);
    const k2 = buildAcquisitionCacheKey({ documentId: 'doc-f1', revisionId: 'rev-1', region: r2 }, p2);
    expect(k1).not.toBe(k2);

    vi.spyOn(PdfRendererAdapter, 'extractPageVectors').mockResolvedValue({
      geometry: { paths: [linePath('v1', 10, 10, 90, 10), linePath('v2', 210, 210, 290, 210)], outside: 0, imageOps: 0, clipOps: 0, layers: [], pageNumber: 1, width: 500, height: 500 },
      textAnchors: [],
      imageXObjectCount: 0,
    } as never);
    const fakeImg = { width: 10, height: 10, data: new Uint8ClampedArray(400) } as ImageData;
    vi.spyOn(PdfRendererAdapter, 'rasterizePageRegion').mockResolvedValue(fakeImg);
    vi.spyOn(rasterClient, 'vectorizeRasterImage').mockResolvedValue([{ points: [0, 0, 50, 50], lengthPx: 70 }]);

    const res1 = await dispatchRegionRecognition({
      documentId: 'doc-f1',
      revisionId: 'rev-1',
      region: r1,
      ocrPage,
      page: makeFakePage(),
    });
    const res2 = await dispatchRegionRecognition({
      documentId: 'doc-f1',
      revisionId: 'rev-1',
      region: r2,
      page: makeFakePage(),
    });
    expect(res1.regionResult?.acquired.ocr.length).toBeGreaterThan(0);
    expect(res2.regionResult?.acquired.ocr).toHaveLength(0);
    expect(res2.regionResult?.acquired.raster).toHaveLength(0);
  });

  it.each([false, true])('reuses one native page extraction without sharing disjoint cropped acquisitions (reverse %s)', async (reverse) => {
    const left = makeRegion('left', 0, 0, 100, 100, { purpose: 'piping', source: 'native' });
    const right = makeRegion('right', 200, 200, 100, 100, { purpose: 'piping', source: 'native' });
    const extract = vi.spyOn(PdfRendererAdapter, 'extractPageVectors').mockResolvedValue({
      geometry: { paths: [linePath('left-only', 10, 10, 90, 10), linePath('right-only', 210, 210, 290, 210)],
        outside: 0, imageOps: 0, clipOps: 0, layers: [], pageNumber: 1, width: 500, height: 500 },
      textAnchors: [],
      imageXObjectCount: 0,
    } as never);
    const order = reverse ? [right, left, right] : [left, right, left];
    for (const region of order) {
      const result = await dispatchRegionRecognition({
        documentId: 'doc-native', revisionId: 'r1', region, page: makeFakePage(),
      });
      expect(result.regionResult?.acquired.paths.map(path => path.id)).toEqual([region.id + '-only']);
    }
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it('F1b: triggers auto raster fallback when a page contains image XObjects alongside a vector border path', async () => {
    const r = makeRegion('scan-with-border', 10, 10, 100, 100, { purpose: 'piping', source: 'auto' });
    vi.spyOn(PdfRendererAdapter, 'extractPageVectors').mockResolvedValue({
      geometry: { paths: [linePath('border', 15, 15, 95, 15)], outside: 0, imageOps: 1, clipOps: 0, layers: [], pageNumber: 1, width: 500, height: 500 },
      textAnchors: [],
      imageXObjectCount: 1,
    } as never);
    const fakeImg = { width: 20, height: 20, data: new Uint8ClampedArray(1600) } as ImageData;
    const rastSpy = vi.spyOn(PdfRendererAdapter, 'rasterizePageRegion').mockResolvedValue(fakeImg);
    vi.spyOn(rasterClient, 'vectorizeRasterImage').mockResolvedValue([]);

    await dispatchRegionRecognition({
      documentId: 'doc-f1b',
      revisionId: 'rev-1',
      region: r,
      page: makeFakePage(),
    });
    expect(rastSpy).toHaveBeenCalledTimes(1);
  });

  it('F2a: copy and offset clear sourceIntervals so reprocess never suppresses original routes', () => {
    const acq: AcquiredRegion = {
      input: { documentId: 'doc', revision: 'doc', region: makeRegion('r', 0, 0, 200, 200) },
      paths: [linePath('p1', 10, 20, 90, 20)],
      text: [],
      ocr: [],
      raster: [],
      notes: [],
    };
    const res = reconstructRegion(acq, profileForRegion(acq.input.region));
    let session = createEditSession(res);
    const origId = res.routes[0].id;
    session = dispatchEngineering(session, { type: 'copy', routeIds: [origId], delta: { x: 0, y: 20 } });
    session = dispatchEngineering(session, { type: 'construct', routeIds: [origId], operation: { kind: 'offset', distancePt: 40 } });
    for (const r of editableRoutes(session.present)) {
      if (r.id !== origId) expect(r.sourceIntervals).toBeUndefined();
    }
    session = dispatchEngineering(session, { type: 'reprocess', profile: res.profile });
    const finalRoutes = editableRoutes(session.present);
    expect(finalRoutes.some(r => r.sourceIntervals?.some(iv => iv.pathId === 'p1'))).toBe(true);
    expect(finalRoutes).toHaveLength(3);
  });

  it('F2c & F2d: Native CAD delete retires split intervals and Native CAD trim slices sourceIntervals across reprocess', () => {
    const acq: AcquiredRegion = {
      input: { documentId: 'doc', revision: 'doc', region: makeRegion('r', 0, 0, 200, 200) },
      paths: [linePath('p1', 0, 50, 100, 50), linePath('p2', 0, 100, 100, 100)],
      text: [],
      ocr: [],
      raster: [],
      notes: [],
    };
    const res = reconstructRegion(acq, profileForRegion(acq.input.region));
    let session = createEditSession(res);
    const r1 = res.routes.find(r => r.sourceIds.some(id => id.startsWith('p1')))!;
    const r2 = res.routes.find(r => r.sourceIds.some(id => id.startsWith('p2')))!;
    session = dispatchEngineering(session, { type: 'split', routeId: r1.id, t: 0.5 });
    const [splitLeft] = editableRoutes(session.present).filter(r => r.id.startsWith('v3/split/'));
    const cadLeft = projectUnifiedCad(session.present).edits.find(e => e.pathId === splitLeft.id)!;
    // F2c: delete splitLeft via Native CAD transaction
    session = dispatchEngineering(session, {
      type: 'native-transaction',
      commands: [{ id: cadLeft.pathId, before: cadLeft }],
    });
    expect(session.present.overlay.retiredRoutes?.some(r => r.id === splitLeft.id)).toBe(true);

    // F2d: shorten r2 [0..100] -> [20..80] via Native CAD transaction
    const cadR2 = projectUnifiedCad(session.present).edits.find(e => e.pathId === r2.id)!;
    const trimmedNative = draftNativePath('line', [{ x: 20, y: 100 }, { x: 80, y: 100 }]);
    session = dispatchEngineering(session, {
      type: 'native-transaction',
      commands: [{ id: cadR2.pathId, before: cadR2, after: { ...cadR2, native: trimmedNative } }],
    });
    const updatedR2 = editableRoutes(session.present).find(r => r.id === r2.id)!;
    expect(updatedR2.sourceIntervals?.[0].t0).toBeCloseTo(0.2, 4);
    expect(updatedR2.sourceIntervals?.[0].t1).toBeCloseTo(0.8, 4);

    session = dispatchEngineering(session, { type: 'reprocess', profile: res.profile });
    const routesAfter = editableRoutes(session.present);
    expect(routesAfter.some(r => r.sourceIntervals?.some(iv => iv.pathId === 'p1' && iv.t0 < 0.45))).toBe(false);
    expect(routesAfter.some(r => r.sourceIntervals?.some(iv => iv.pathId === 'p2' && iv.t0 < 0.15))).toBe(false);
  });

  it('keeps the untouched right remnant when the left remnant is deleted and the route is rebuilt', () => {
    const acq: AcquiredRegion = {
      input: { documentId: 'doc', revision: 'rev', region: makeRegion('route', 0, 0, 200, 150) },
      paths: [linePath('pipe', 0, 50, 100, 50)], text: [], ocr: [], raster: [], notes: [],
    };
    const complete = reconstructRegion(acq, profileForRegion(acq.input.region));
    const candidate = complete.routes[0];
    const [interval] = candidate.sourceIntervals!;
    const middle: Route = {
      ...candidate, id: 'middle', curve: { kind: 'line', line: { a: {x: 40, y: 50}, b: {x: 60, y: 50} } },
      sourceIntervals: [{ ...interval, t0: 0.4, t1: 0.6 }],
    };
    let session = createEditSession({ ...complete, routes: [middle] });
    session = dispatchEngineering(session, { type: 'delete', routeIds: ['middle'] });
    const rebuild = { type: 'replace-reconstruction', result: complete } as const;
    session = dispatchEngineering(session, rebuild);
    const [left, right] = editableRoutes(session.present);
    expect(left.sourceIntervals?.[0].t1).toBeCloseTo(0.4);
    expect(right.sourceIntervals?.[0].t0).toBeCloseTo(0.6);
    session = dispatchEngineering(session, { type: 'delete', routeIds: [left.id] });
    for (let i = 0; i < 2; i++) {
      session = dispatchEngineering(session, rebuild);
      expect(editableRoutes(session.present)).toEqual([right]);
    }
  });

  it('does not invent quarter-span cuts from paired parallel source intervals', () => {
    const source = (pathId: string, t0: number, t1: number) => ({ pathId, segmentIndex: 0, t0, t1 });
    const acq: AcquiredRegion = {
      input: { documentId: 'doc', revision: 'rev', region: makeRegion('paired', 0, 0, 200, 150) },
      paths: [], text: [], ocr: [], raster: [], notes: [],
    };
    const model = reconstructRegion(acq, profileForRegion(acq.input.region));
    const route = (id: string, a: number, b: number): Route => ({
      id, kind: 'paired-boundary', sourceIds: ['edge-a', 'edge-b'],
      curve: { kind: 'line', line: { a: { x: a, y: 50 }, b: { x: b, y: 50 } } },
      sourceIntervals: [source('edge-a', a / 100, b / 100), source('edge-b', a / 100, b / 100)],
    });
    const left = route('left', 0, 50);
    const right = route('right', 50, 100);
    let session = createEditSession({ ...model, routes: [left, right] });
    session = dispatchEngineering(session, { type: 'delete', routeIds: [left.id] });
    session = dispatchEngineering(session, { type: 'replace-reconstruction', result: { ...model, routes: [route('complete', 0, 100)] } });
    expect(editableRoutes(session.present)).toEqual([right]);
    expect(session.present.base.notes.join(' ')).toMatch(/no new cut was inferred/);
  });

  it('F6: recognizes multi-segment extracted SymbolTemplates inside a larger route network', () => {
    const tplRegion = makeRegion('sym', 0, 0, 50, 50, { purpose: 'symbol-example' });
    const symAcq: AcquiredRegion = {
      input: { documentId: 'doc', revision: 'doc', region: tplRegion },
      paths: [linePath('s1', 10, 10, 20, 25), linePath('s2', 20, 25, 30, 10)],
      text: [],
      ocr: [],
      raster: [],
      notes: [],
    };
    const tpl = extractSymbolTemplate({
      acquired: symAcq,
      name: 'V-Check',
      componentType: 'valve',
      customPortsSheet: [
        { id: 'in', x: 10, y: 10, orientation: { x: -1, y: 0 }, connectionType: 'process' },
        { id: 'out', x: 30, y: 10, orientation: { x: 1, y: 0 }, connectionType: 'process' },
      ],
    });
    const routes: Route[] = [
      { id: 'pipe-in', kind: 'centerline', sourceIds: ['a'], curve: { kind: 'line', line: { a: { x: 0, y: 10 }, b: { x: 10, y: 10 } } } },
      { id: 'sym-1', kind: 'centerline', sourceIds: ['s1'], curve: { kind: 'line', line: { a: { x: 10, y: 10 }, b: { x: 20, y: 25 } } } },
      { id: 'sym-2', kind: 'centerline', sourceIds: ['s2'], curve: { kind: 'line', line: { a: { x: 20, y: 25 }, b: { x: 30, y: 10 } } } },
      { id: 'pipe-out', kind: 'centerline', sourceIds: ['b'], curve: { kind: 'line', line: { a: { x: 30, y: 10 }, b: { x: 60, y: 10 } } } },
      { id: 'other-1', kind: 'centerline', sourceIds: ['c'], curve: { kind: 'line', line: { a: { x: 0, y: 60 }, b: { x: 30, y: 60 } } } },
      { id: 'other-2', kind: 'centerline', sourceIds: ['d'], curve: { kind: 'line', line: { a: { x: 30, y: 60 }, b: { x: 30, y: 90 } } } },
      { id: 'other-3', kind: 'centerline', sourceIds: ['e'], curve: { kind: 'line', line: { a: { x: 30, y: 90 }, b: { x: 60, y: 90 } } } },
    ];
    const comps = recognizeComponents(routes, reconstructTopology(routes), {}, [{
      id: tpl.id!,
      kind: 'valve',
      ports: 2,
      segments: tpl.segments!,
      portDefs: tpl.ports,
    }]);
    const matched = comps.find(c => c.matchedTemplateId === tpl.id);
    expect(matched).toBeDefined();
    expect(matched?.kind).toBe('valve');
    expect(matched?.routeIds).toHaveLength(2);
    expect(matched?.portMap).toHaveLength(2);
  });

  it('IR-206: refreshes related dimension evidence in its own units and preserves manual lengths', async () => {
    const dimReg = makeRegion('reg-dim', 0, 0, 200, 120, { purpose: 'dimensions', source: 'native', advanced: { dimensionUnit: 'cm' } });
    const pipeReg = makeRegion('reg-pipe', 0, 0, 200, 120, { purpose: 'piping', source: 'native' });
    const group: RecognitionGroup = {
      id: 'g-dim',
      name: 'Dim Group',
      primaryRegionIds: [pipeReg.id],
      relatedRegions: [{ id: 'e1', regionId: dimReg.id, relationship: 'dimensions' }],
    };
    const dimAcq: AcquiredRegion = {
      input: { documentId: 'doc-d', revision: 'rev-d', region: dimReg },
      paths: [
        linePath('w1', 20, 40, 20, 60, 0.25),
        linePath('w2', 120, 40, 120, 60, 0.25),
        linePath('dim-line', 20, 60, 120, 60, 0.25, 'P-DIM'),
      ],
      text: [{ id: 'lbl', text: '240', x: 60, y: 62, width: 20, height: 6, fontSize: 6, angleRad: 0 }],
      ocr: [],
      raster: [],
      notes: [],
    };
    const pipeAcq: AcquiredRegion = {
      input: { documentId: 'doc-d', revision: 'rev-d', region: pipeReg },
      paths: [linePath('pipe-main', 20, 40, 120, 40, 3)],
      text: [],
      ocr: [],
      raster: [],
      notes: [],
    };
    const dimRes = await dispatchRegionRecognition({
      documentId: 'doc-d',
      revisionId: 'rev-d',
      region: dimReg,
      allRegions: [pipeReg, dimReg],
      groups: [group],
      acquiredOverride: dimAcq,
    });
    const priorMap = new Map([[dimReg.id, dimRes]]);
    const pipeRes = await dispatchRegionRecognition({
      documentId: 'doc-d',
      revisionId: 'rev-d',
      region: pipeReg,
      allRegions: [pipeReg, dimReg],
      groups: [group],
      acquiredOverride: pipeAcq,
    }, priorMap);
    expect(pipeRes.model?.spatial.routes[0]?.lengthMm).toBe(2400);

    const newDim = await dispatchRegionRecognition({
      documentId: 'doc-d', revisionId: 'rev-d', region: dimReg,
      allRegions: [pipeReg, dimReg], groups: [group],
      acquiredOverride: { ...dimAcq, text: dimAcq.text.map(t => ({ ...t, text: '320' })) },
    });
    const reprocess = {
      documentId: 'doc-d', revisionId: 'rev-d', region: pipeReg,
      allRegions: [pipeReg, dimReg], groups: [group], acquiredOverride: pipeAcq,
    };
    const updated = await dispatchRegionRecognition({
      ...reprocess, existingSession: pipeRes.session!,
    }, new Map([[dimReg.id, newDim]]));
    expect(updated.model?.spatial.routes[0]?.lengthMm).toBe(3200);

    const independent = await dispatchRegionRecognition({
      ...reprocess, groups: [], existingSession: updated.session!,
    });
    expect(independent.model?.spatial.routes[0]?.lengthMm).toBeUndefined();

    const manual = dispatchEngineering(updated.session!, { type: 'length', routeId: updated.regionResult!.routes[0].id, lengthMm: 1111 });
    const anchored = await dispatchRegionRecognition({
      ...reprocess, existingSession: manual,
    }, new Map([[dimReg.id, newDim]]));
    expect(anchored.model?.spatial.routes[0]?.lengthMm).toBe(1111);

    const foreign = { ...dimReg, id: 'foreign', pageNumber: 2, rect: { ...dimReg.rect, x: 200 } };
    const foreignGroup: RecognitionGroup = {
      ...group, relatedRegions: [{ id: 'reg-foreign', regionId: foreign.id, relationship: 'dimensions', transform: { offsetX: -200, offsetY: 0 } }],
    };
    const foreignDim = await dispatchRegionRecognition({
      documentId: 'doc-d', revisionId: 'rev-d', region: foreign,
      acquiredOverride: {
        ...dimAcq,
        input: { ...dimAcq.input, region: foreign },
        paths: [
          linePath('w1', 220, 40, 220, 60, 0.25),
          linePath('w2', 320, 40, 320, 60, 0.25),
          linePath('dim-line', 220, 60, 320, 60, 0.25, 'P-DIM'),
        ],
        text: dimAcq.text.map(t => ({ ...t, x: t.x + 200 })),
      },
    });
    const registered = await dispatchRegionRecognition({
      ...reprocess, allRegions: [pipeReg, foreign], groups: [foreignGroup],
    }, new Map([[foreign.id, foreignDim]]));
    expect(registered.model?.spatial.routes[0]?.lengthMm).toBe(2400);
  });

  it('IR-207: preserves fitting sourceIds and remainingPathIds ancestry across fragmented fitting bars', () => {
    const acq: AcquiredRegion = {
      input: { documentId: 'doc', revision: 'doc', region: makeRegion('r', 0, 0, 100, 100) },
      paths: [
        linePath('pipe1', 10, 50, 40, 50, 1),
        linePath('pipe2', 44, 50, 90, 50, 1),
        linePath('f1a', 40, 44, 40, 47.5, 0.5, 'P-FLANGE'),
        linePath('f1b', 40, 48.5, 40, 56, 0.5, 'P-FLANGE'),
        linePath('f2', 44, 45, 44, 55, 0.5, 'P-FLANGE'),
      ],
      text: [],
      ocr: [],
      raster: [],
      notes: [],
    };
    const res = reconstructRegion(acq, profileForRegion(acq.input.region));
    expect(res.routes.filter(r => r.componentHint === 'flange')).toHaveLength(1);
    expect(res.remainingPathIds).toContain('f1a');
    expect(res.remainingPathIds).toContain('f1b');
    expect(res.remainingPathIds).toContain('f2');
  });
});
