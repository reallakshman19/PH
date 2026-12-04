import type { OcrEnginePageInput } from './engines/ocrEngineContract';
import type { OcrDiagnostic } from './types';
import type { OcrRegion } from './ocrRegionModel';
import type {
  PdfRasterImageMimeType,
  PdfRasterizerDocumentLike,
  PdfPageRasterizerOptions,
  RasterizedPdfPage,
} from './pdfPageRasterizer';
import {
  calculateAdaptiveOcrScale,
  rasterizePdfPageForOcr,
  rasterizedPdfPageToOcrEnginePageInput,
} from './pdfPageRasterizer';
import { createOcrExecutionPolicy } from './ocrExecutionPolicy';
import type { OcrPreprocessingOptions } from './preprocessing/ocrImagePreprocessor';

// Bound adaptive magnification for very small or accidental selections.
const MAX_ADAPTIVE_REGION_SCALE = 12;

export interface ResolveOcrRegionPageInputInput extends PdfPageRasterizerOptions {
  region: OcrRegion;
  pdfBytes?: Uint8Array | null;
  document?: PdfRasterizerDocumentLike | null;
  fallbackPageInput?: OcrEnginePageInput | null;
}

export interface ResolveOcrRegionPageInputResult {
  pageInput: OcrEnginePageInput;
  rasterizedPage: RasterizedPdfPage | null;
  source: 'pdf-raster' | 'fallback';
  diagnostics: OcrDiagnostic[];
}

export interface RasterizeOcrRegionToPageInputInput {
  region: OcrRegion;
  pdfBytes?: Uint8Array | null;
  document?: PdfRasterizerDocumentLike | null;
  scale?: number;
  maxCanvasPixels?: number;
  mimeType?: PdfRasterImageMimeType;
  quality?: number;
  suppressAnnotations?: boolean;
  includeOriginal?: boolean;
  canvasFactory?: PdfPageRasterizerOptions['canvasFactory'];
  preprocessing?: OcrPreprocessingOptions;
  signal?: AbortSignal;
}

export async function resolveOcrRegionPageInput(
  input: ResolveOcrRegionPageInputInput,
): Promise<ResolveOcrRegionPageInputResult> {
  if (input.pdfBytes || input.document) {
    return rasterizeOcrRegionToPageInput(input);
  }

  if (input.fallbackPageInput) {
    return {
      pageInput: normalizeFallbackRegionPageInput(
        input.fallbackPageInput,
        input.region,
      ),
      rasterizedPage: null,
      source: 'fallback',
      diagnostics: [
        {
          level: 'info',
          code: 'OCR_REGION_RASTERIZED',
          pageIndex: input.region.pageIndex,
          message: 'Using fallback OCR page input for selected region.',
        },
      ],
    };
  }

  throw new Error('No PDF bytes, PDF document, or fallback page input supplied for OCR region.');
}

export function getOcrRegionRasterScale(region: OcrRegion, maxCanvasPixels: number, requestedScale = 300 / 72): number {
  return Math.min(MAX_ADAPTIVE_REGION_SCALE, calculateAdaptiveOcrScale({
    width: region.bbox.width,
    height: region.bbox.height,
    requestedScale,
    maxCanvasPixels,
    isRegionCrop: true,
  }));
}

export async function rasterizeOcrRegionToPageInput(
  input: RasterizeOcrRegionToPageInputInput,
): Promise<ResolveOcrRegionPageInputResult> {
  const maxCanvasPixels = input.maxCanvasPixels ?? createOcrExecutionPolicy().maxCanvasPixels;
  const scale = input.scale ?? getOcrRegionRasterScale(input.region, maxCanvasPixels);

  const rasterizedPage = await rasterizePdfPageForOcr({
    pdfBytes: input.pdfBytes ?? undefined,
    document: input.document ?? undefined,
    pageIndex: input.region.pageIndex,
    region: input.region.bbox,
    scale,
    maxCanvasPixels,
    mimeType: input.mimeType ?? 'image/png',
    quality: input.quality ?? 0.92,
    suppressAnnotations: input.suppressAnnotations,
    includeOriginal: input.includeOriginal,
    canvasFactory: input.canvasFactory,
    preprocessing: input.preprocessing ?? { mode: 'sauvola' },
    signal: input.signal,
  });

  const pageInput = rasterizedPdfPageToOcrEnginePageInput(rasterizedPage);

  return {
    pageInput: {
      ...pageInput,
      region: input.region.bbox,
    },
    rasterizedPage,
    source: 'pdf-raster',
    diagnostics: rasterizedPage.diagnostics,
  };
}

export function normalizeFallbackRegionPageInput(
  pageInput: OcrEnginePageInput,
  region: OcrRegion,
): OcrEnginePageInput {
  return {
    ...pageInput,
    pageIndex: region.pageIndex,
    width: region.bbox.width,
    height: region.bbox.height,
    region: region.bbox,
  };
}
