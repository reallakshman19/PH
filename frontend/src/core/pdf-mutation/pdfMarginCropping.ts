import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import {
  createMarkupSpace,
  viewRectToPdfRect,
  viewPointToPdf,
  pdfPointToView,
} from '@/core/pdf-annotations/markupGeometry';

export interface UniformMarginTrim {
  topPt: number;
  bottomPt: number;
  leftPt: number;
  rightPt: number;
}

export interface DetectedBoundingBox {
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
}

export type CropMode = 'auto' | 'uniform' | 'reset';

export interface CropMarginOptions {
  mode: CropMode;
  uniformMargins?: UniformMarginTrim;
  autoPaddingPt?: number;
  pageIndices?: readonly number[];
  signal?: AbortSignal;
  /** Optional pre-computed detected content boxes per page index for auto mode */
  detectedBoxes?: Record<number, DetectedBoundingBox>;
}

export interface CropMarginResult {
  modifiedBytes: Uint8Array;
  croppedPageCount: number;
  changes: PageCropChange[];
}

/**
 * Inspects a pixel buffer (RGBA) and calculates the bounding box of non-white / non-transparent content.
 * Returns coordinates converted into PDF user-space points (bottom-left origin), respecting page rotation.
 */
export function calculateContentBoundingBoxFromRgba(
  data: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number,
  pageWidth: number,
  pageHeight: number,
  paddingPt: number = 14,
  pageRotation: number = 0,
  cropOffset: { x: number; y: number } = { x: 0, y: 0 },
): DetectedBoundingBox {
  if (canvasWidth <= 0 || canvasHeight <= 0) {
    return { xPt: cropOffset.x, yPt: cropOffset.y, widthPt: pageWidth, heightPt: pageHeight };
  }

  let minX = canvasWidth;
  let maxX = -1;
  let minY = canvasHeight;
  let maxY = -1;

  for (let y = 0; y < canvasHeight; y++) {
    for (let x = 0; x < canvasWidth; x++) {
      const idx = (y * canvasWidth + x) * 4;
      const r = data[idx]!;
      const g = data[idx + 1]!;
      const b = data[idx + 2]!;
      const a = data[idx + 3]!;

      // Check if pixel has content (not white and not fully transparent)
      const isBlank = a < 20 || (r > 245 && g > 245 && b > 245);
      if (!isBlank) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // If no content found (blank page), return full page bounds
  if (maxX === -1 || maxY === -1) {
    return { xPt: cropOffset.x, yPt: cropOffset.y, widthPt: pageWidth, heightPt: pageHeight };
  }

  const normRotation = ((pageRotation % 360) + 360) % 360;
  const isSwapped = normRotation === 90 || normRotation === 270;
  const viewerWidth = isSwapped ? pageHeight : pageWidth;
  const viewerHeight = isSwapped ? pageWidth : pageHeight;

  const scaleX = viewerWidth / canvasWidth;
  const scaleY = viewerHeight / canvasHeight;

  const vLeft = Math.max(0, minX * scaleX - paddingPt);
  const vTop = Math.max(0, minY * scaleY - paddingPt);
  const vRight = Math.min(viewerWidth, (maxX + 1) * scaleX + paddingPt);
  const vBottom = Math.min(viewerHeight, (maxY + 1) * scaleY + paddingPt);
  const vWidth = vRight - vLeft;
  const vHeight = vBottom - vTop;

  const space = createMarkupSpace(
    {
      x: cropOffset.x,
      y: cropOffset.y,
      width: pageWidth,
      height: pageHeight,
    },
    normRotation,
  );

  const [x1, y1, x2, y2] = viewRectToPdfRect(
    { x: vLeft, y: vTop, width: vWidth, height: vHeight },
    space,
  );

  return {
    xPt: x1,
    yPt: y1,
    widthPt: x2 - x1,
    heightPt: y2 - y1,
  };
}


/** Native crop only: content streams and authored/native annotations remain in place. */
export async function cropPdfMargins(
  sourceBytes: Uint8Array,
  options: CropMarginOptions,
): Promise<CropMarginResult> {
  throwIfAborted(options.signal, 'crop pdf margins: start');
  if (!sourceBytes?.length) throw new Error('Cannot crop margins of empty source bytes.');
  const lib = await pdfLib();
  const doc = await lib.PDFDocument.load(sourceBytes, { updateMetadata: false });
  const changes = applyPdfCrop(doc, lib, options);
  if (!changes.length) return { modifiedBytes: sourceBytes, croppedPageCount: 0, changes };
  throwIfAborted(options.signal, 'crop pdf margins: save');
  return { modifiedBytes: await doc.save({ updateFieldAppearances: false }), croppedPageCount: changes.length, changes };
}

type Box = { x: number; y: number; width: number; height: number };
export interface PageCropChange {
  pageIndex: number;
  previous: Box;
  next: Box;
  /** Top-left coordinates in the new viewport relative to the old. */
  shift: { x: number; y: number };
  userUnit: number;
  rotation: 0 | 90 | 180 | 270;
  /** Uniform fit factor; crop and original-scale resize omit it. */
  contentScale?: number;
  displayWidth: number;
  displayHeight: number;
}

function intersection(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 && [x, y, width, height].every(Number.isFinite)
    ? { x, y, width, height } : null;
}

export function planManualCrop(current: Box, rotation: number, margins: UniformMarginTrim): Box {
  const { topPt, rightPt, bottomPt, leftPt } = margins;
  const space = createMarkupSpace(current, rotation);
  const sideways = space.rotation % 180 !== 0;
  const width = (sideways ? current.height : current.width) - leftPt - rightPt;
  const height = (sideways ? current.width : current.height) - topPt - bottomPt;
  if (![topPt, rightPt, bottomPt, leftPt].every(v => Number.isFinite(v) && v >= 0)
    || width < 1 || height < 1) throw new Error('Margins must leave at least one PDF unit on each side of the visible area.');
  const [x, y, x2, y2] = viewRectToPdfRect({ x: leftPt, y: topPt, width, height }, space);
  return { x, y, width: x2 - x, height: y2 - y };
}

export function applyPdfCrop(
  doc: import('pdf-lib').PDFDocument,
  lib: Awaited<ReturnType<typeof pdfLib>>,
  options: CropMarginOptions,
): PageCropChange[] {
  const total = doc.getPageCount();
  if (!total) throw new Error('Cannot crop margins on an empty PDF document.');
  const indices = options.pageIndices === undefined
    ? Array.from({ length: total }, (_, i) => i)
    : [...new Set(options.pageIndices)];
  // An empty set must never mean all pages.
  if (!indices.length || indices.some(i => !Number.isInteger(i) || i < 0 || i >= total)) {
    throw new Error('Select one or more valid pages to crop.');
  }
  const key = lib.PDFName.of('DocPlaneOriginalCropBox');
  const plans = indices.flatMap(pageIndex => {
    throwIfAborted(options.signal, 'crop pdf margins: page');
    const page = doc.getPage(pageIndex);
    const media = page.getMediaBox();
    const previous = intersection(page.getCropBox(), media) ?? media;
    const declaredUnit = page.node.lookupMaybe(lib.PDFName.of('UserUnit'), lib.PDFNumber)?.asNumber() ?? 1;
    const userUnit = Number.isFinite(declaredUnit) && declaredUnit > 0 ? declaredUnit : 1;
    const rotation = page.getRotation().angle;
    const before = createMarkupSpace(previous, rotation);
    const original = page.node.lookupMaybe(key, lib.PDFArray);
    let next: Box | null = null;
    if (options.mode === 'reset') {
      if (!original || original.size() !== 4) return [];
      const values = [0, 1, 2, 3].map(i => original.lookupMaybe(i, lib.PDFNumber)?.asNumber() ?? NaN);
      const [x, y, right, top] = values;
      next = intersection({ x, y, width: right - x, height: top - y }, media);
    } else if (options.mode === 'uniform') {
      if (!options.uniformMargins) throw new Error('Enter the four crop margins.');
      const { topPt, rightPt, bottomPt, leftPt } = options.uniformMargins;
      next = planManualCrop(previous, rotation, { topPt: topPt / userUnit, rightPt: rightPt / userUnit, bottomPt: bottomPt / userUnit, leftPt: leftPt / userUnit });
    } else {
      const detected = options.detectedBoxes?.[pageIndex];
      // Failed or missing detection must not invent a trim.
      if (detected) {
        next = intersection({
          x: detected.xPt, y: detected.yPt,
          width: detected.widthPt, height: detected.heightPt,
        }, previous);
      }
    }
    if (!next || (previous.x === next.x && previous.y === next.y
      && previous.width === next.width && previous.height === next.height)) return [];
    const after = createMarkupSpace(next, rotation);
    const reference = viewPointToPdf(0, 0, before);
    const shift = pdfPointToView(reference.x, reference.y, after);
    return [{
      page, original, change: {
        pageIndex, previous, next, userUnit, rotation: after.rotation,
        shift: { x: shift.x * userUnit, y: shift.y * userUnit },
        displayWidth: (after.rotation % 180 ? next.height : next.width) * userUnit,
        displayHeight: (after.rotation % 180 ? next.width : next.height) * userUnit,
      },
    }];
  });
  // All selected pages are validated before mutating any dictionary.
  for (const { page, original, change: { previous, next } } of plans) {
    if (options.mode === 'reset') page.node.delete(key);
    else if (!original) {
      page.node.set(key, doc.context.obj([
        previous.x, previous.y, previous.x + previous.width, previous.y + previous.height,
      ]));
    }
    page.setCropBox(next.x, next.y, next.width, next.height);
  }
  return plans.map(({ change }) => change);
}
