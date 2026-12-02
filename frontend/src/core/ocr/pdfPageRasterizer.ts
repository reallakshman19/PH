import {
  getDocument,
  GlobalWorkerOptions,
  OPS,
} from 'pdfjs-dist';
import { maskOutsidePaintedImages, readPaintedImageBoxes } from './ocrMixedRasterMask';
import type {
  OcrAffineTransform,
  OcrDiagnostic,
  OcrPageResult,
} from './types';
import { raceWithAbort, throwIfAborted } from '../cancellation/operationCancellation';
import {
  cloneOcrAffineTransform,
  extractScaleOneViewportTransform,
} from './ocrViewportGeometry';
import type {
  OcrEnginePageInput,
} from './engines/ocrEngineContract';
import type {
  PdfRect,
} from '../writer-v2/types';
import {
  convertTextContentToOcrPageResult,
  type PdfNativeTextItem,
} from './ocrPdfSourceBridge';
import {
  preprocessOcrImageData,
  type OcrPreprocessingOptions,
} from './preprocessing/ocrImagePreprocessor';

export type PdfRasterImageMimeType =
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp';

export interface PdfRasterizerViewport {
  width: number;
  height: number;
  transform?: readonly number[];
  convertToPdfPoint?: (x: number, y: number) => number[];
  convertToViewportRectangle?: (rect: number[]) => number[];
}

export interface PdfRasterizerRenderTask {
  promise: Promise<void>;
  cancel?: () => void;
}

export interface PdfRasterizerPageLike {
  pageNumber: number;
  /** PDF.js source user-space bounds, including CropBox offsets. */
  view?: number[];
  getViewport: (input: { scale: number }) => PdfRasterizerViewport;
  render: (input: {
    canvas: unknown;
    canvasContext: unknown;
    viewport: PdfRasterizerViewport;
    recordImages?: boolean;
  }) => PdfRasterizerRenderTask;
  readonly imageCoordinates?: unknown;
  getTextContent?: () => Promise<{ items: unknown[] }>;
  getOperatorList?: () => Promise<{ fnArray: number[] }>;
}

export interface PdfRasterizerDocumentLike {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfRasterizerPageLike>;
  destroy?: () => Promise<void>;
}

export interface PdfRasterCanvasHandle {
  canvas: unknown;
  context: unknown;
  width: number;
  height: number;
  toBytes: (
    mimeType: PdfRasterImageMimeType,
    quality?: number,
  ) => Promise<Uint8Array>;
  cropToBytes: (
    crop: PdfRasterCropRect,
    mimeType: PdfRasterImageMimeType,
    quality?: number,
  ) => Promise<Uint8Array>;
  maskOutsideImages?: (boxes: readonly PdfRect[]) => void;
  dispose?: () => void;
}

export interface PdfRasterCanvasFactory {
  createCanvas: (
    width: number,
    height: number,
  ) => PdfRasterCanvasHandle;
}

export interface PdfRasterCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfPageRasterizerOptions {
  scale?: number;
  maxCanvasPixels?: number;
  mimeType?: PdfRasterImageMimeType;
  quality?: number;
  canvasFactory?: PdfRasterCanvasFactory;
  preprocessing?: OcrPreprocessingOptions;
  signal?: AbortSignal;
  forceOcr?: boolean;
  /** Full-document OCR can consume verified native text without a raster. */
  skipNativePageRaster?: boolean;
}

export interface RasterizePdfPageInput extends PdfPageRasterizerOptions {
  pdfBytes?: Uint8Array;
  document?: PdfRasterizerDocumentLike;
  pageIndex: number;
  region?: PdfRect;
}

export interface RasterizePdfPagesInput extends PdfPageRasterizerOptions {
  pdfBytes?: Uint8Array;
  document?: PdfRasterizerDocumentLike;
  pageIndexes: number[];
}

export interface RasterizedPdfPage {
  pageIndex: number;
  pageNumber: number;
  imageBytes: Uint8Array;
  width: number;
  height: number;
  rasterWidth: number;
  rasterHeight: number;
  scale: number;
  region?: PdfRect;
  pixelToPdfTransform?: OcrAffineTransform;
  viewportTransform?: OcrAffineTransform;
  embeddedTextLength?: number;
  nativePageResult?: OcrPageResult;
  isBlank?: boolean;
  diagnostics: OcrDiagnostic[];
}

export interface RasterizePdfPagesResult {
  pages: RasterizedPdfPage[];
  diagnostics: OcrDiagnostic[];
}

export interface PdfPageRasterizerWorkerOptions {
  workerSrc: string;
}

let workerConfigured = false;

export function configurePdfPageRasterizerWorker(
  options: PdfPageRasterizerWorkerOptions,
): void {
  if (workerConfigured) return;

  GlobalWorkerOptions.workerSrc = options.workerSrc;
  workerConfigured = true;
}

export async function loadPdfDocumentForOcrRasterizer(
  pdfBytes: Uint8Array,
): Promise<PdfRasterizerDocumentLike> {
  const data = new Uint8Array(pdfBytes);
  const task = getDocument({ data });
  return task.promise as unknown as Promise<PdfRasterizerDocumentLike>;
}

export async function rasterizePdfPageForOcr(
  input: RasterizePdfPageInput,
): Promise<RasterizedPdfPage> {
  throwIfAborted(input.signal, 'begin OCR page rasterization');
  const ownsDocument = !input.document;
  const document = await raceWithAbort(
    resolvePdfRasterizerDocument(input),
    input.signal,
    'load document for OCR rasterization',
  );
  const pageNumber = input.pageIndex + 1;

  try {
    if (pageNumber < 1 || pageNumber > document.numPages) {
      return {
        pageIndex: input.pageIndex,
        pageNumber,
        imageBytes: new Uint8Array(),
        width: 0,
        height: 0,
        rasterWidth: 0,
        rasterHeight: 0,
        scale: input.scale ?? 2,
        region: input.region,
        diagnostics: [
          {
            level: 'error',
            code: 'INVALID_OCR_RESULT',
            pageIndex: input.pageIndex,
            message: `PDF pageIndex ${input.pageIndex} is outside document page range.`,
          },
        ],
      };
    }

    const page = await raceWithAbort(
      document.getPage(pageNumber),
      input.signal,
      'load selected OCR page',
    );
    const baseViewport = page.getViewport({ scale: 1 });
    const viewportTransform = extractScaleOneViewportTransform(baseViewport);
    const requestedScale = input.scale ?? 2;
    const diagnostics: OcrDiagnostic[] = [];
    let embeddedTextLength = 0;
    let nativePageResult: OcrPageResult | undefined;
    let isBlank = false;
    let expectedImages = 0;

    try {
      if (!input.region && !input.forceOcr && page.getTextContent && page.getOperatorList) {
        const textContent = await raceWithAbort(page.getTextContent(), input.signal, 'read native PDF text');
        const items = Array.isArray(textContent.items) ? textContent.items : [];
        const nativeTextLength = items.reduce(
          (acc: number, item: unknown) =>
            acc + (typeof (item as { str?: unknown })?.str === 'string' ? (item as { str: string }).str.trim().length : 0),
          0,
        );
        const operators = await raceWithAbort(page.getOperatorList(), input.signal, 'inspect PDF page operators');
        if (nativeTextLength > 0 && operators) {
          embeddedTextLength = nativeTextLength;
          nativePageResult = convertTextContentToOcrPageResult({
            pageIndex: input.pageIndex,
            width: baseViewport.width,
            height: baseViewport.height,
            viewportTransform,
            items: items as PdfNativeTextItem[],
          });
          if (!nativePageResult.words?.length) {
            nativePageResult = undefined;
          } else if (containsRasterImage(operators.fnArray)) {
            nativePageResult = { ...nativePageResult, pageType: 'mixed' };
            // PDF.js records ordinary image footprints; masks and optimized
            // repeated/grouped images are not safe to assume all recorded.
            const imageOps = operators.fnArray.filter(isRasterImageOperator);
            expectedImages = !operators.fnArray.includes(OPS.beginGroup)
              && imageOps.every((op) => op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject)
              && imageOps.length <= 64 ? imageOps.length : 0;
          }
        } else if (nativeTextLength === 0 && operators && !containsVisiblePageOperators(operators.fnArray)) {
          isBlank = true;
          diagnostics.push({
            level: 'info',
            code: 'PAGE_KNOWN_BLANK',
            pageIndex: input.pageIndex,
            message: 'PDF page has no text, vector, or image content.',
          });
        }
      }
    } catch {
      throwIfAborted(input.signal, 'inspect native OCR page content');
      // Non-fatal if native text extraction is unavailable
    }

    if (input.skipNativePageRaster && !input.region && !input.forceOcr && nativePageResult?.pageType === 'bornDigital') {
      const skipped: OcrDiagnostic = {
        level: 'info',
        code: 'OCR_NATIVE_RASTER_SKIPPED',
        pageIndex: input.pageIndex,
        message: 'Used the original PDF text without rendering this page for OCR.',
      };
      return {
        pageIndex: input.pageIndex,
        pageNumber,
        imageBytes: new Uint8Array(),
        width: baseViewport.width,
        height: baseViewport.height,
        rasterWidth: 0,
        rasterHeight: 0,
        scale: requestedScale,
        ...(viewportTransform ? { viewportTransform } : {}),
        embeddedTextLength,
        nativePageResult: {
          ...nativePageResult,
          diagnostics: [...(nativePageResult.diagnostics ?? []), skipped],
        },
        diagnostics: [...diagnostics, skipped],
      };
    }

    const scale = clampScaleForMaxPixels({
      width: baseViewport.width,
      height: baseViewport.height,
      requestedScale,
      maxCanvasPixels: input.maxCanvasPixels ?? 16_000_000,
    });

    const viewport = page.getViewport({ scale });
    const canvasFactory = input.canvasFactory ?? createBrowserPdfRasterCanvasFactory({
      preprocessing: input.preprocessing,
    });
    const canvas = canvasFactory.createCanvas(
      Math.max(1, Math.floor(viewport.width)),
      Math.max(1, Math.floor(viewport.height)),
    );

    try {
      const renderTask = page.render({
        canvas: canvas.canvas,
        canvasContext: canvas.context,
        viewport,
        ...(expectedImages ? { recordImages: true } : {}),
      });

      await raceWithAbort(
        renderTask.promise,
        input.signal,
        'render selected OCR region',
        () => { renderTask.cancel?.(); },
      );

      if (nativePageResult?.pageType === 'mixed') {
        const boxes = readPaintedImageBoxes(page.imageCoordinates, expectedImages, canvas.width, canvas.height);
        const regionMaskApplied = Boolean(boxes && canvas.maskOutsideImages);
        if (boxes) canvas.maskOutsideImages?.(boxes);
        nativePageResult = {
          ...nativePageResult,
          diagnostics: [
            ...(nativePageResult.diagnostics ?? []),
            {
              level: regionMaskApplied ? 'info' : 'warning',
              code: regionMaskApplied ? 'OCR_MIXED_IMAGE_REGIONS' : 'OCR_MIXED_FULL_PAGE_FALLBACK',
              message: regionMaskApplied
                ? 'Original PDF text was retained; OCR was limited to verified image regions.'
                : 'Image boundaries could not be verified. Whole-page OCR was used with native-text reconciliation.',
              pageIndex: input.pageIndex,
            },
          ],
        };
      }

      const mimeType = input.mimeType ?? 'image/png';
      const quality = input.quality ?? 0.92;

      // OCR regions are stored in unrotated PDF user space, not rendered
      // viewport coordinates. PDF.js owns rotation and CropBox transforms.
      const pdfBounds = page.view && page.view.length === 4
        ? {
            x: page.view[0],
            y: page.view[1],
            width: page.view[2] - page.view[0],
            height: page.view[3] - page.view[1],
          }
        : { x: 0, y: 0, width: baseViewport.width, height: baseViewport.height };

      if (input.region) {
        const validation = validatePdfRegion(input.region, pdfBounds);
        if (validation.length > 0) {
          throw new Error(validation[0].message);
        }
      }

      const crop = input.region
        ? pdfRectToRasterCropRect({
            rect: input.region,
            pageWidth: baseViewport.width,
            pageHeight: baseViewport.height,
            rasterWidth: canvas.width,
            rasterHeight: canvas.height,
            viewport,
          })
        : null;
      const rasterWidth = crop ? Math.max(1, Math.floor(crop.width)) : canvas.width;
      const rasterHeight = crop ? Math.max(1, Math.floor(crop.height)) : canvas.height;

      const imageBytes = await raceWithAbort(
        crop
          ? canvas.cropToBytes(crop, mimeType, quality)
          : canvas.toBytes(mimeType, quality),
        input.signal,
        'encode selected OCR region',
      );
      throwIfAborted(input.signal, 'publish selected OCR raster');
      const pixelToPdfTransform = derivePixelToPdfTransform({
        viewport,
        crop,
        rasterWidth,
        rasterHeight,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        fallbackPdfBounds: input.region ?? pdfBounds,
      });


      if (input.region) {
        diagnostics.push({
          level: 'info',
          code: 'OCR_REGION_RASTERIZED',
          pageIndex: input.pageIndex,
          message: 'PDF page region was rasterized for OCR.',
        });
      }

      return {
        pageIndex: input.pageIndex,
        pageNumber,
        imageBytes,
        width: input.region?.width ?? baseViewport.width,
        height: input.region?.height ?? baseViewport.height,
        rasterWidth,
        rasterHeight,
        scale,
        region: input.region,
        pixelToPdfTransform,
        ...(viewportTransform ? { viewportTransform } : {}),
        embeddedTextLength,
        nativePageResult,
        ...(isBlank ? { isBlank } : {}),
        diagnostics,
      };
    } finally {
      canvas.dispose?.();
    }
  } finally {
    if (ownsDocument) {
      await document.destroy?.().catch(() => undefined);
    }
  }
}

export async function rasterizePdfPagesForOcr(
  input: RasterizePdfPagesInput,
): Promise<RasterizePdfPagesResult> {
  throwIfAborted(input.signal, 'begin OCR pages rasterization');
  const ownsDocument = !input.document;
  const document = await raceWithAbort(
    resolvePdfRasterizerDocument(input),
    input.signal,
    'load document for OCR batch rasterization',
  );
  const pages: RasterizedPdfPage[] = [];

  try {
    for (const pageIndex of normalizePageIndexes(input.pageIndexes)) {
      throwIfAborted(input.signal, 'rasterize next OCR page');
      pages.push(
        await rasterizePdfPageForOcr({
          document,
          pageIndex,
          scale: input.scale,
          maxCanvasPixels: input.maxCanvasPixels,
          mimeType: input.mimeType,
          quality: input.quality,
          canvasFactory: input.canvasFactory,
          preprocessing: input.preprocessing,
          forceOcr: input.forceOcr,
          skipNativePageRaster: input.skipNativePageRaster,
          signal: input.signal,
        }),
      );
    }

    return {
      pages,
      diagnostics: pages.flatMap((page) => page.diagnostics),
    };
  } finally {
    if (ownsDocument) {
      await document.destroy?.().catch(() => undefined);
    }
  }
}

export function rasterizedPdfPageToOcrEnginePageInput(
  page: RasterizedPdfPage,
): OcrEnginePageInput {
  const viewportTransform = cloneOcrAffineTransform(page.viewportTransform);
  return {
    pageIndex: page.pageIndex,
    imageBytes: page.imageBytes,
    width: page.width,
    height: page.height,
    region: page.region,
    rasterWidth: page.rasterWidth,
    rasterHeight: page.rasterHeight,
    pixelToPdfTransform: page.pixelToPdfTransform,
    ...(viewportTransform ? { viewportTransform } : {}),
    embeddedTextLength: page.embeddedTextLength,
    nativePageResult: page.nativePageResult,
    ...(page.isBlank ? { isBlank: true } : {}),
  };
}

function containsVisiblePageOperators(operators: number[]): boolean {
  if (containsRasterImage(operators)) {
    return true;
  }
  const visibleOps = new Set<number>([
    OPS.showText,
    OPS.showSpacedText,
    OPS.nextLineShowText,
    OPS.nextLineSetSpacingShowText,
    OPS.stroke,
    OPS.closeStroke,
    OPS.fill,
    OPS.eoFill,
    OPS.fillStroke,
    OPS.eoFillStroke,
    OPS.closeFillStroke,
    OPS.closeEOFillStroke,
    OPS.shadingFill,
    OPS.paintFormXObjectBegin,
  ]);
  return operators.some((op) => visibleOps.has(op));
}

const rasterImageOperators = new Set([
    OPS.paintImageMaskXObject,
    OPS.paintImageMaskXObjectGroup,
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
    OPS.paintInlineImageXObjectGroup,
    OPS.paintImageXObjectRepeat,
    OPS.paintImageMaskXObjectRepeat,
    OPS.paintSolidColorImageMask,
  ]);

function isRasterImageOperator(op: number): boolean {
  return rasterImageOperators.has(op);
}

function containsRasterImage(operators: number[]): boolean {
  return operators.some(isRasterImageOperator);
}

export function rasterizedPdfPagesToOcrEnginePageInputs(
  pages: RasterizedPdfPage[],
): OcrEnginePageInput[] {
  return pages.map((page) =>
    rasterizedPdfPageToOcrEnginePageInput(page),
  );
}

export function pdfRectToRasterCropRect(input: {
  rect: PdfRect;
  pageWidth: number;
  pageHeight: number;
  rasterWidth: number;
  rasterHeight: number;
  viewport?: PdfRasterizerViewport;
}): PdfRasterCropRect {
  if (input.viewport?.convertToViewportRectangle) {
    const rectangle = input.viewport.convertToViewportRectangle([
      input.rect.x,
      input.rect.y,
      input.rect.x + input.rect.width,
      input.rect.y + input.rect.height,
    ]);
    const scaleX = input.rasterWidth / input.viewport.width;
    const scaleY = input.rasterHeight / input.viewport.height;
    return clampRasterCropRect({
      x: Math.min(rectangle[0], rectangle[2]) * scaleX,
      y: Math.min(rectangle[1], rectangle[3]) * scaleY,
      width: Math.abs(rectangle[2] - rectangle[0]) * scaleX,
      height: Math.abs(rectangle[3] - rectangle[1]) * scaleY,
    }, {
      width: input.rasterWidth,
      height: input.rasterHeight,
    });
  }

  const scaleX = input.rasterWidth / Math.max(1, input.pageWidth);
  const scaleY = input.rasterHeight / Math.max(1, input.pageHeight);

  return clampRasterCropRect(
    {
      x: input.rect.x * scaleX,
      y: (input.pageHeight - input.rect.y - input.rect.height) * scaleY,
      width: input.rect.width * scaleX,
      height: input.rect.height * scaleY,
    },
    {
      width: input.rasterWidth,
      height: input.rasterHeight,
    },
  );
}

function createOcrRasterSurface(width: number, height: number) {
  // Use the same canvas backend on the main thread and in a worker when available.
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context) return { canvas, context };
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context) return { canvas, context };
  }
  throw new Error('2D canvas context is unavailable for OCR rasterization.');
}

export function createBrowserPdfRasterCanvasFactory(
  options: { preprocessing?: OcrPreprocessingOptions } = {},
): PdfRasterCanvasFactory {
  return {
    createCanvas(width, height) {
      const { canvas, context } = createOcrRasterSurface(width, height);

      return {
        canvas,
        context,
        width,
        height,
        maskOutsideImages: (boxes) => maskOutsidePaintedImages(context, width, height, boxes),
        toBytes: async (mimeType, quality) => {
          if (options.preprocessing && options.preprocessing.mode !== 'none' && 'getImageData' in context) {
            const imgData = context.getImageData(0, 0, width, height);
            preprocessOcrImageData(imgData, options.preprocessing);
            context.putImageData(imgData, 0, 0);
          }
          return canvasToBytes(canvas, mimeType, quality);
        },
        cropToBytes: async (crop, mimeType, quality) => {
          const cropW = Math.max(1, Math.floor(crop.width));
          const cropH = Math.max(1, Math.floor(crop.height));
          const { canvas: cropped, context: croppedContext } = createOcrRasterSurface(cropW, cropH);

          croppedContext.drawImage(
            canvas as CanvasImageSource,
            crop.x,
            crop.y,
            crop.width,
            crop.height,
            0,
            0,
            cropW,
            cropH,
          );

          if (options.preprocessing && options.preprocessing.mode !== 'none' && 'getImageData' in croppedContext) {
            const imgData = croppedContext.getImageData(0, 0, cropW, cropH);
            preprocessOcrImageData(imgData, options.preprocessing);
            croppedContext.putImageData(imgData, 0, 0);
          }

          return canvasToBytes(cropped, mimeType, quality);
        },
      };
    },
  };
}

export function createMemoryPdfRasterCanvasFactory(): PdfRasterCanvasFactory {
  return {
    createCanvas(width, height) {
      const bytes = createSyntheticRasterBytes(width, height);

      return {
        canvas: {
          width,
          height,
        },
        context: {},
        width,
        height,
        async toBytes() {
          return bytes;
        },
        async cropToBytes(crop) {
          return createSyntheticRasterBytes(
            Math.max(1, Math.floor(crop.width)),
            Math.max(1, Math.floor(crop.height)),
          );
        },
      };
    },
  };
}

function createSyntheticRasterBytes(
  width: number,
  height: number,
): Uint8Array {
  const header = `PDFHUB_RASTER:${Math.floor(width)}x${Math.floor(height)}:`;
  const encoder = new TextEncoder();
  return encoder.encode(header);
}

async function resolvePdfRasterizerDocument(input: {
  pdfBytes?: Uint8Array;
  document?: PdfRasterizerDocumentLike;
}): Promise<PdfRasterizerDocumentLike> {
  if (input.document) {
    return input.document;
  }

  if (!input.pdfBytes) {
    throw new Error('Either pdfBytes or document must be supplied for OCR rasterization.');
  }

  return loadPdfDocumentForOcrRasterizer(input.pdfBytes);
}

function normalizePageIndexes(
  pageIndexes: number[],
): number[] {
  return [...new Set(
    pageIndexes
      .filter((pageIndex) => Number.isInteger(pageIndex) && pageIndex >= 0),
  )].sort((a, b) => a - b);
}

function clampScaleForMaxPixels(input: {
  width: number;
  height: number;
  requestedScale: number;
  maxCanvasPixels: number;
}): number {
  const basePixels = Math.max(1, input.width * input.height);
  const requestedPixels = basePixels * input.requestedScale * input.requestedScale;

  if (requestedPixels <= input.maxCanvasPixels) {
    return input.requestedScale;
  }

  return Math.max(
    0.25,
    Math.sqrt(input.maxCanvasPixels / basePixels),
  );
}

function validatePdfRegion(
  region: PdfRect,
  page: {
    x: number;
    y: number;
    width: number;
    height: number;
  },
): OcrDiagnostic[] {
  const diagnostics: OcrDiagnostic[] = [];

  const valid =
    Number.isFinite(region.x)
    && Number.isFinite(region.y)
    && Number.isFinite(region.width)
    && Number.isFinite(region.height)
    && region.width > 0
    && region.height > 0
    && region.x >= page.x
    && region.y >= page.y
    && region.x + region.width <= page.x + page.width
    && region.y + region.height <= page.y + page.height;

  if (!valid) {
    diagnostics.push({
      level: 'error',
      code: 'OUT_OF_PAGE_BBOX',
      message: 'OCR raster region is outside PDF page bounds.',
    });
  }

  return diagnostics;
}

/**
 * Inverse map from OCR crop pixels to original PDF user-space points.
 * A rotated/CropBox PDF uses PageViewport.convertToPdfPoint; synthetic
 * rasterizers lacking PDF.js coordinates get a conservative 0-degree fallback.
 */
function derivePixelToPdfTransform(input: {
  viewport: PdfRasterizerViewport;
  crop: PdfRasterCropRect | null;
  rasterWidth: number;
  rasterHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  fallbackPdfBounds: PdfRect;
}): readonly [number, number, number, number, number, number] {
  const { viewport, crop, rasterWidth, rasterHeight } = input;
  const pdfAt = (pixelX: number, pixelY: number): number[] => {
    if (viewport.convertToPdfPoint) {
      const rasterX = (crop?.x ?? 0) + pixelX * (crop?.width ?? input.canvasWidth) / rasterWidth;
      const rasterY = (crop?.y ?? 0) + pixelY * (crop?.height ?? input.canvasHeight) / rasterHeight;
      return viewport.convertToPdfPoint(
        rasterX * viewport.width / input.canvasWidth,
        rasterY * viewport.height / input.canvasHeight,
      );
    }
    const bounds = input.fallbackPdfBounds;
    return [
      bounds.x + pixelX * bounds.width / rasterWidth,
      bounds.y + bounds.height - pixelY * bounds.height / rasterHeight,
    ];
  };
  const origin = pdfAt(0, 0);
  const xUnit = pdfAt(1, 0);
  const yUnit = pdfAt(0, 1);
  return [
    xUnit[0] - origin[0],
    xUnit[1] - origin[1],
    yUnit[0] - origin[0],
    yUnit[1] - origin[1],
    origin[0],
    origin[1],
  ];
}

function clampRasterCropRect(
  crop: PdfRasterCropRect,
  raster: {
    width: number;
    height: number;
  },
): PdfRasterCropRect {
  const x = clamp(crop.x, 0, raster.width);
  const y = clamp(crop.y, 0, raster.height);
  const right = clamp(crop.x + crop.width, 0, raster.width);
  const bottom = clamp(crop.y + crop.height, 0, raster.height);

  return {
    x,
    y,
    width: Math.max(1, right - x),
    height: Math.max(1, bottom - y),
  };
}

function clamp(
  value: number,
  min: number,
  max: number,
): number {
  return Math.max(min, Math.min(value, max));
}

async function canvasToBytes(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  mimeType: PdfRasterImageMimeType,
  quality?: number,
): Promise<Uint8Array> {
  if ('convertToBlob' in canvas && typeof canvas.convertToBlob === 'function') {
    const blob = await canvas.convertToBlob({ type: mimeType, quality });
    return new Uint8Array(await blob.arrayBuffer());
  }

  if ('toBlob' in canvas && typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (value) => {
          if (value) resolve(value);
          else reject(new Error('Canvas toBlob returned null.'));
        },
        mimeType,
        quality,
      );
    });

    return new Uint8Array(await blob.arrayBuffer());
  }

  if ('toDataURL' in canvas && typeof canvas.toDataURL === 'function') {
    const dataUrl = canvas.toDataURL(mimeType, quality);
    return dataUrlToBytes(dataUrl);
  }

  throw new Error('Canvas cannot be converted to bytes in this runtime.');
}

function dataUrlToBytes(
  dataUrl: string,
): Uint8Array {
  const [, base64 = ''] = dataUrl.split(',');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

/**
 * Calculates the optimal adaptive scale targeting 300 DPI (~4.1667 user-space scale)
 * or higher for small region crops, safely clamped by maxCanvasPixels.
 */
export function calculateAdaptiveOcrScale(input: {
  width: number;
  height: number;
  targetDpi?: number;
  requestedScale?: number;
  maxCanvasPixels?: number;
  isRegionCrop?: boolean;
}): number {
  const targetDpi = input.targetDpi ?? 300;
  const standardScale = targetDpi / 72;
  let baseScale = input.requestedScale ?? standardScale;

  if (input.isRegionCrop) {
    if (input.height > 0 && input.height < 60) {
      const minTextScale = 180 / input.height;
      baseScale = Math.max(baseScale, minTextScale);
    }
  }

  return clampScaleForMaxPixels({
    width: input.width,
    height: input.height,
    requestedScale: baseScale,
    maxCanvasPixels: input.maxCanvasPixels ?? 16_000_000,
  });
}
