import type { PdfRect, WriterPdfFlowSlot } from '../types';
import { pdfLib } from '@/core/pdf/lazyPdfLib';

export type PdfFlowPageBasis = WriterPdfFlowSlot['basis'];
export type FlowMatrix = [number, number, number, number, number, number];

export async function readPdfFlowPageBasis(page: import('pdf-lib').PDFPage): Promise<PdfFlowPageBasis> {
  const { PDFName, PDFNumber } = await pdfLib();
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  // PDF.js uses MediaBox if the boxes do not intersect.
  const w = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const h = Math.min(media.y + media.height, crop.y + crop.height) - y;
  const effective = w > 0 && h > 0 ? { x, y, width: w, height: h } : media;
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  const userUnit = page.node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber() ?? 1;
  if (![0, 90, 180, 270].includes(rotation) || !Number.isFinite(userUnit) || userUnit <= 0
      || ![effective.x, effective.y, effective.width, effective.height].every(Number.isFinite)
      || effective.width <= 0 || effective.height <= 0) {
    throw new Error('This page has unsupported Auto-flow geometry.');
  }
  const side = rotation === 90 || rotation === 270;
  return { x: effective.x, y: effective.y, width: (side ? effective.height : effective.width) * userUnit,
    height: (side ? effective.width : effective.height) * userUnit, rotation, userUnit };
}

export function sameFlowBasis(a: PdfFlowPageBasis, b: PdfFlowPageBasis) {
  return a.rotation === b.rotation && a.userUnit === b.userUnit
    && (['x', 'y', 'width', 'height'] as const).every(key => Math.abs(a[key] - b[key]) < .025);
}

/** Display-space, bottom-left points to the unrotated PDF user-space. */
export function flowDisplayMatrix(basis: PdfFlowPageBasis): FlowMatrix {
  const { x, y, width, height, rotation } = basis;
  const s = 1 / basis.userUnit;
  switch (rotation) {
    case 90: return [0, s, -s, 0, x + height * s, y];
    case 180: return [-s, 0, 0, -s, x + width * s, y + height * s];
    case 270: return [0, -s, s, 0, x, y + width * s];
    default: return [s, 0, 0, s, x, y];
  }
}

export function transformFlowRect(rect: PdfRect, [a,b,c,d,e,f]: FlowMatrix): PdfRect {
  const x1 = a * rect.x + c * rect.y + e;
  const y1 = b * rect.x + d * rect.y + f;
  const x2 = a * (rect.x + rect.width) + c * (rect.y + rect.height) + e;
  const y2 = b * (rect.x + rect.width) + d * (rect.y + rect.height) + f;
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}
