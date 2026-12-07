import { expect, it } from 'vitest';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import type { PageCropChange } from '@/core/pdf-mutation/pdfMarginCropping';
import { computeRealWorldDistance } from '@/core/annotations/calibration';
import type { PdfAnnotation } from '@/core/annotations/types';
import { remapCropAnnotation, remapCropWriter } from './cropOverlayGeometry';

const basis = { x: 20, y: 30, width: 320, height: 220, rotation: 90, userUnit: 1 };
const source: WriterElementV2 = {
  id: 'story', pageIndex: 0, documentFingerprint: 'example', type: 'richNote',
  rect: { x: 50, y: 40, width: 30, height: 40 }, style: { zIndex: 2 },
  pdfFlowBasis: basis, pdfFlowSlots: [{ pageId: 'second', pageIndex: 1, rect: { x: 35, y: 30, width: 60, height: 75 }, basis }],
  callout: { anchorPoint: { x: 57, y: 42 }, leaderColor: '#000', leaderStyle: 'line', leaderWidth: 1 },
  createdAt: '', updatedAt: '', locked: false, hidden: false,
};

it('retains the Writer box, callout and approved continuation in display bottom-left coordinates', () => {
  const change: PageCropChange = {
    pageIndex: 0, previous: { x: 20, y: 30, width: 220, height: 320 },
    next: { x: 32, y: 47, width: 199, height: 282 }, rotation: 90, userUnit: 1,
    shift: { x: -17, y: -12 }, displayWidth: 282, displayHeight: 199,
  };
  const result = remapCropWriter(source, new Map([[0, change], [1, { ...change, pageIndex: 1 }]]));
  expect(result.rect).toEqual({ x: 33, y: 31, width: 30, height: 40 });
  expect(result.callout?.anchorPoint).toEqual({ x: 40, y: 33 });
  expect(result.pdfFlowBasis).toEqual({ x: 32, y: 47, width: 282, height: 199, rotation: 90, userUnit: 1 });
  expect(result.pdfFlowSlots?.[0]).toMatchObject({ pageId: 'second', rect: { x: 18, y: 21, width: 60, height: 75 }, basis: result.pdfFlowBasis });
  expect(source.rect.x).toBe(50);
});

it('keeps engineering distance invariant and scales Writer dimensions without rasterizing', () => {
  const change: PageCropChange = {
    pageIndex: 0, previous: { x: 20, y: 30, width: 220, height: 320 },
    next: { x: 10, y: -5, width: 110, height: 200 }, rotation: 90, userUnit: 1,
    shift: { x: 20, y: 0 }, displayWidth: 200, displayHeight: 110, contentScale: 0.5,
  };
  const annotation: PdfAnnotation = {
    id: 'pipe', pageNumber: 1, type: 'line',
    rect: { x: 20, y: 20, width: 100, height: 1 },
    data: { p1: { x: 20, y: 20 }, p2: { x: 120, y: 20 }, isPipeRun: true, dimensionScale: 100, coordinateSpace: 'page' },
    createdAt: 0, updatedAt: 0,
  };
  const fitted = remapCropAnnotation(annotation, change);
  const measured = (item: PdfAnnotation) => computeRealWorldDistance(item.data.p1!, item.data.p2!, { scaleRatio: item.data.dimensionScale!, unit: 'mm', precision: 3 });
  expect(measured(fitted)).toBeCloseTo(measured(annotation), 8);
  const writer = remapCropWriter({ ...source, style: { zIndex: 2, fontSize: 14, padding: 6 } }, new Map([[0, change]]));
  expect(writer.rect).toEqual({ x: 45, y: 20, width: 15, height: 20 });
  expect(writer.style).toMatchObject({ fontSize: 7, padding: 3 });
});
