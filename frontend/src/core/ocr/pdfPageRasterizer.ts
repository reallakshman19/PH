import { readNativePageOperators, nativePageImagePaint } from '../document-source/nativePageOperators';
import { nativePaintNeedsReconciliation,reconcileNativeCanvas,recoverEmptyNativeReading,requiresUnmaskedNativeRecovery,markUnmaskedNativeRecovery } from './layout/nativeRegionVisibility';
import { readNativePageStructure } from '../document-source/nativePageStructure';
import { readNativePageTextContent } from '../document-source/nativePageTextContent';
import {
  AnnotationMode,
  getDocument,
  GlobalWorkerOptions,
  OPS,
  type PDFPageProxy,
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
  projectRectWithAffineTransform,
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
    annotationMode?: number;
    transform?: [number, number, number, number, number, number];
  }) => PdfRasterizerRenderTask;
  readonly imageCoordinates?: unknown;
  getTextContent?: (options?: { disableNormalization?: boolean }) => Promise<{
    items: unknown[];
    styles?: Record<string, unknown>;
  }>;
  getOperatorList?: () => Promise<{ fnArray: number[]; argsArray?: unknown[] }>;
}

export interface PdfRasterizerDocumentLike {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfRasterizerPageLike>;
  destroy?: () => Promise<void>;
  getData?: () => Promise<Uint8Array>;
}

export interface PdfRasterCanvasHandle {
  canvas: unknown;
  context: unknown;
  width: number;
  height: number;
  toBytes: (
    mimeType: PdfRasterImageMimeType,
    quality?: number,
    skipPreprocessing?: boolean,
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

export interface PdfPageRasterizerOptions {
  scale?: number;
  maxCanvasPixels?: number;
  mimeType?: PdfRasterImageMimeType;
  quality?: number;
  canvasFactory?: PdfRasterCanvasFactory;
  preprocessing?: OcrPreprocessingOptions;
  signal?: AbortSignal;
  forceOcr?: boolean;
  /** For source-only region review, omit PDF annotation appearances. */
  suppressAnnotations?: boolean;
  /** Full-document OCR can consume verified native text without a raster. */
  skipNativePageRaster?: boolean;
  /** Also retain the original rendered pixels for side-by-side crop review. */
  includeOriginal?: boolean;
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
  originalImageBytes?: Uint8Array;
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
  /** Verified painted-image footprints in PDF user space. */
  paintedImageRegions?: PdfRect[];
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
  // Retain sanitized embedded font metadata only for the dedicated OCR proxy.
  // The normal viewer retains its existing memory policy; disposal releases this proxy.
  const task = getDocument({ data, fontExtraProperties: true });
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

    if (!input.region && !input.forceOcr) {
      const warnNative=(label:string,cause:unknown)=>{
        throwIfAborted(input.signal,'inspect native OCR page content');
        diagnostics.push({level:'warning',code:'OCR_MIXED_FULL_PAGE_FALLBACK',pageIndex:input.pageIndex,message:label+': '+String(cause)});
      };
      const [textContent,operators]=await Promise.all([
        page.getTextContent?readNativePageTextContent(page,'normalized',()=>page.getTextContent!(),input.signal,'read native OCR page text').catch(cause=>{warnNative('Native text unavailable',cause);return undefined;}):undefined,
        page.getOperatorList?readNativePageOperators(page,'default',input.signal).catch(cause=>{warnNative('Native operator inspection unavailable',cause);return undefined;}):undefined,
      ]);
      const items=Array.isArray(textContent?.items)?textContent.items:[];
      const nativeTextLength=items.reduce((acc:number,item:unknown)=>acc+(typeof (item as {str?:unknown})?.str==='string'?(item as {str:string}).str.trim().length:0),0);
      if(nativeTextLength>0){
        try{
          const native=convertTextContentToOcrPageResult({pageIndex:input.pageIndex,width:baseViewport.width,height:baseViewport.height,viewportTransform,items:items as PdfNativeTextItem[]});
          if(native.words?.length){
            embeddedTextLength=nativeTextLength;
            // Unknown image coverage is mixed, never proof of a text-only page.
            nativePageResult=!operators||containsRasterImage(operators.fnArray)?{...native,pageType:'mixed'}:native;
            if(operators&&nativePageResult.pageType==='mixed'){
              const paint=nativePageImagePaint(operators.fnArray);
              expectedImages=paint.oneBoxPerPaintPossible&&paint.paintOperationCount<=64?paint.paintOperationCount:0;
            }
          }
        }catch(cause){warnNative('Native text conversion unavailable',cause);}
      }else if(textContent&&operators&&!containsVisiblePageOperators(operators.fnArray)){
        isBlank=true;
        diagnostics.push({level:'info',code:'PAGE_KNOWN_BLANK',pageIndex:input.pageIndex,message:'PDF page has no text, vector, or image content.'});
      }
    }

    if(nativePageResult?.pageType==='bornDigital'&&document.getData&&page.view?.length===4){
      try{
        const structured=await readNativePageStructure(page as unknown as PDFPageProxy,{getData:()=>document.getData!()},input.signal??new AbortController().signal);
        if(structured)nativePageResult=structured;
      }catch(cause){
        throwIfAborted(input.signal,'read common native document structure');
        diagnostics.push({level:'warning',code:'TABLE_EXTRACTION_PARTIAL',pageIndex:input.pageIndex,message:'Native structure incomplete; original extracted text retained: '+String(cause)});
      }
    }

    if (input.skipNativePageRaster && !input.region && !input.forceOcr && nativePageResult?.pageType === 'bornDigital' && !nativePaintNeedsReconciliation(nativePageResult)) {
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

    const maxCanvasPixels = input.maxCanvasPixels ?? 16_000_000;
    // Region selections are in unrotated PDF user space including CropBox offsets.
    const pdfBounds = page.view?.length === 4
      ? {
          x: page.view[0],
          y: page.view[1],
          width: page.view[2] - page.view[0],
          height: page.view[3] - page.view[1],
        }
      : { x: 0, y: 0, width: baseViewport.width, height: baseViewport.height };
    const regionPlan = input.region
      ? createRegionRasterPlan({ region: input.region, pdfBounds, viewportTransform, requestedScale, maxCanvasPixels })
      : undefined;
    const scale = regionPlan?.scale ?? clampScaleForMaxPixels({
      width: baseViewport.width,
      height: baseViewport.height,
      requestedScale,
      maxCanvasPixels,
    });
    const viewport = page.getViewport({ scale });
    const canvasFactory = input.canvasFactory ?? createBrowserPdfRasterCanvasFactory({
      preprocessing: input.preprocessing,
    });
    const canvas = canvasFactory.createCanvas(
      regionPlan?.width ?? Math.max(1, Math.floor(viewport.width)),
      regionPlan?.height ?? Math.max(1, Math.floor(viewport.height)),
    );

    try {
      const renderTask = page.render({
        canvas: canvas.canvas,
        canvasContext: canvas.context,
        viewport,
        ...(expectedImages ? { recordImages: true } : {}),
        ...(input.suppressAnnotations ? { annotationMode: AnnotationMode.DISABLE } : {}),
        ...(regionPlan ? { transform: regionPlan.renderTransform } : {}),
      });

      await raceWithAbort(
        renderTask.promise,
        input.signal,
        'render selected OCR region',
        () => { renderTask.cancel?.(); },
      );

      const mimeType = input.mimeType ?? 'image/png';
      const quality = input.quality ?? 0.92;
      const originalImageBytes = input.includeOriginal ? await raceWithAbort(
        canvas.toBytes(mimeType, quality, true), input.signal, 'encode original OCR crop',
      ) : undefined;

      let paintedImageBoxes:PdfRect[]|null=null;
      if (nativePageResult?.pageType === 'mixed') {
        const boxes = readPaintedImageBoxes(page.imageCoordinates, expectedImages, canvas.width, canvas.height);
        paintedImageBoxes=boxes;
        const regionMaskApplied = Boolean(boxes && canvas.maskOutsideImages);
        // Mask after source structure has consumed the original painted pixels.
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

      const pixelToPdfTransform = regionPlan?.pixelToPdfTransform ?? derivePagePixelToPdfTransform({
        viewport,
        rasterWidth: canvas.width,
        rasterHeight: canvas.height,
        pdfBounds,
      });

      const paintedImageRegions=paintedImageBoxes&&pixelToPdfTransform?paintedImageBoxes.flatMap(box=>{
        const projected=projectRectWithAffineTransform(box,pixelToPdfTransform);
        const x=Math.max(pdfBounds.x,projected.x),y=Math.max(pdfBounds.y,projected.y);
        const right=Math.min(pdfBounds.x+pdfBounds.width,projected.x+projected.width);
        const top=Math.min(pdfBounds.y+pdfBounds.height,projected.y+projected.height);
        return [x,y,right,top].every(Number.isFinite)&&right>x&&top>y?[{x,y,width:right-x,height:top-y}]:[];
      }):undefined;
      if(nativePageResult?.pageType==='mixed'&&paintedImageRegions&&paintedImageRegions.length===expectedImages&&expectedImages>0){
        nativePageResult={...nativePageResult,sourceImageRegions:paintedImageRegions};
        // Keep existing masked OCR and native reconciliation. Reconstruct
        // native tables only outside measured image footprints.
        if(canvas.maskOutsideImages&&document.getData&&page.view?.length===4){
          try{
            const structured=await readNativePageStructure(page as unknown as PDFPageProxy,{getData:()=>document.getData!()},input.signal??new AbortController().signal,paintedImageRegions);
            // Measured native paragraphs and individual captions matter even
            // when this mixed sheet contains no table. Preserve source roles.
            if(structured?.structureReadingOrder&&structured.blocks.length){
              nativePageResult={...structured,sourceImageRegions:paintedImageRegions,
                diagnostics:[...(nativePageResult.diagnostics??[]),...(structured.diagnostics??[])]};
            }
          }catch(cause){
            throwIfAborted(input.signal,'read mixed native table structure');
            nativePageResult={...nativePageResult,diagnostics:[...(nativePageResult.diagnostics??[]),
              {level:'warning',code:'TABLE_EXTRACTION_PARTIAL',pageIndex:input.pageIndex,message:'Mixed native table reconstruction incomplete; original readings retained: '+String(cause)}]};
          }
        }
      }
      if(nativePageResult&&!input.region){
        const before=nativePageResult;
        const reconciled=reconcileNativeCanvas(before,canvas.context,canvas.width,canvas.height);
        nativePageResult=recoverEmptyNativeReading(before,reconciled);
        if(requiresUnmaskedNativeRecovery(before,nativePageResult)){
          nativePageResult=markUnmaskedNativeRecovery(nativePageResult);
          paintedImageBoxes=null;
        }
      }
      if(paintedImageBoxes)canvas.maskOutsideImages?.(paintedImageBoxes);
      const imageBytes = await raceWithAbort(
        canvas.toBytes(mimeType, quality),
        input.signal,
        'encode selected OCR raster',
      );
      throwIfAborted(input.signal, 'publish selected OCR raster');
      if (input.region) {
        diagnostics.push({
          level: 'info',
          code: 'OCR_REGION_RASTERIZED',
          pageIndex: input.pageIndex,
          message: `PDF selection rendered directly at ${canvas.width} × ${canvas.height} pixels for OCR.`,
        });
      }

      return {
        pageIndex: input.pageIndex,
        pageNumber,
        imageBytes,
        ...(originalImageBytes ? { originalImageBytes } : {}),
        width: input.region?.width ?? baseViewport.width,
        height: input.region?.height ?? baseViewport.height,
        rasterWidth: canvas.width,
        rasterHeight: canvas.height,
        scale,
        region: input.region,
        pixelToPdfTransform,
        ...(viewportTransform ? { viewportTransform } : {}),
        embeddedTextLength,
        nativePageResult,
        ...(paintedImageRegions?.length?{paintedImageRegions}:{}),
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

/** Compatibility projection of common image paint evidence. */
export function containsRasterImage(operators: number[]): boolean {
  return nativePageImagePaint(operators).hasRasterImage;
}

export function rasterizedPdfPagesToOcrEnginePageInputs(
  pages: RasterizedPdfPage[],
): OcrEnginePageInput[] {
  return pages.map((page) =>
    rasterizedPdfPageToOcrEnginePageInput(page),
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
        toBytes: async (mimeType, quality, skipPreprocessing) => {
          if (!skipPreprocessing && options.preprocessing && options.preprocessing.mode !== 'none' && 'getImageData' in context) {
            const imgData = context.getImageData(0, 0, width, height);
            preprocessOcrImageData(imgData, options.preprocessing);
            context.putImageData(imgData, 0, 0);
          }
          return canvasToBytes(canvas, mimeType, quality);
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

const MAX_REGION_CANVAS_SIDE = 8192;

function createRegionRasterPlan(input: {
  region: PdfRect;
  pdfBounds: PdfRect;
  viewportTransform?: OcrAffineTransform;
  requestedScale: number;
  maxCanvasPixels: number;
}): {
  width: number;
  height: number;
  scale: number;
  renderTransform: [number, number, number, number, number, number];
  pixelToPdfTransform: OcrAffineTransform;
} {
  const { region, pdfBounds } = input;
  if (
    ![region.x, region.y, region.width, region.height].every(Number.isFinite)
    || region.width <= 0 || region.height <= 0
    || region.x < pdfBounds.x || region.y < pdfBounds.y
    || region.x + region.width > pdfBounds.x + pdfBounds.width
    || region.y + region.height > pdfBounds.y + pdfBounds.height
  ) {
    throw new Error('OCR raster region is outside PDF page bounds.');
  }

  // Real PDF.js always provides this transform. Synthetic adapters can use the
  // identity-scale, unrotated, top-origin fallback for their test surfaces.
  const basis = input.viewportTransform ?? [1, 0, 0, -1, -pdfBounds.x, pdfBounds.y + pdfBounds.height];
  const crop = projectRectWithAffineTransform(region, basis);
  const budget = Math.floor(input.maxCanvasPixels);
  if (!Number.isFinite(budget) || budget < 1 || !Number.isFinite(input.requestedScale) || input.requestedScale <= 0
      || !Number.isFinite(crop.width * crop.height) || crop.width <= 0 || crop.height <= 0) {
    throw new Error('Invalid OCR region raster dimensions or pixel budget.');
  }

  // Constrain both pixel area and side length before allocating a canvas.
  // The side bound also protects minimum-one-pixel rounding for thin strips.
  const side = Math.min(MAX_REGION_CANVAS_SIDE, budget);
  const scale = Math.min(
    input.requestedScale,
    Math.sqrt(budget / (crop.width * crop.height)),
    side / Math.max(crop.width, crop.height),
  );
  const width = Math.max(1, Math.floor(crop.width * scale));
  const height = Math.max(1, Math.floor(crop.height * scale));
  const pxPerViewportX = width / crop.width;
  const pxPerViewportY = height / crop.height;

  // PDF.js applies the extra transform before its viewport transform. Fit the
  // fractional selection exactly into integer canvas dimensions without
  // sampling or painting the rest of the sheet onto a giant output canvas.
  const renderTransform: [number, number, number, number, number, number] = [
    pxPerViewportX / scale, 0, 0, pxPerViewportY / scale,
    -crop.x * pxPerViewportX, -crop.y * pxPerViewportY,
  ];
  const [a, b, c, d, e, f] = basis;
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || determinant === 0) {
    throw new Error('Cannot invert the PDF viewport for OCR Area.');
  }
  const left = crop.x - e;
  const top = crop.y - f;
  return {
    width,
    height,
    scale,
    renderTransform,
    pixelToPdfTransform: [
      d / determinant / pxPerViewportX,
      -b / determinant / pxPerViewportX,
      -c / determinant / pxPerViewportY,
      a / determinant / pxPerViewportY,
      (d * left - c * top) / determinant,
      (-b * left + a * top) / determinant,
    ],
  };
}

function derivePagePixelToPdfTransform(input: {
  viewport: PdfRasterizerViewport;
  rasterWidth: number;
  rasterHeight: number;
  pdfBounds: PdfRect;
}): OcrAffineTransform {
  const { viewport, rasterWidth, rasterHeight, pdfBounds } = input;
  const pdfAt = (x: number, y: number): number[] => viewport.convertToPdfPoint?.(
    x * viewport.width / rasterWidth,
    y * viewport.height / rasterHeight,
  ) ?? [
    pdfBounds.x + x * pdfBounds.width / rasterWidth,
    pdfBounds.y + pdfBounds.height - y * pdfBounds.height / rasterHeight,
  ];
  const origin = pdfAt(0, 0);
  const xUnit = pdfAt(1, 0);
  const yUnit = pdfAt(0, 1);
  return [
    xUnit[0] - origin[0], xUnit[1] - origin[1],
    yUnit[0] - origin[0], yUnit[1] - origin[1],
    origin[0], origin[1],
  ];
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
