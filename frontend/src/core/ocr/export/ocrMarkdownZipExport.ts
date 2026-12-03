import { assertOcrOutput } from '../ocrOutputPolicy';
import JSZip from 'jszip';
import type { PageGraph, PageNode } from '../../pages/types';
import type { PdfRect } from '../../writer-v2/types';
import type { OcrCorrection } from '../ocrCorrections';
import { resolveEffectiveOcrCoverage } from '../ocrCoverage';
import type { OcrRegion, OcrRegionExportMark } from '../ocrRegionModel';
import { rasterizeRegionForOcrWithOptionalWorker } from '../ocrWorkerRasterBridge';
import {
  createDefaultOcrRasterWorkerClient,
  type OcrRasterWorkerClient,
} from '../workers/ocrRasterWorkerClient';
import type { OcrDocumentResult } from '../types';
import {
  projectOcrToMarkdownDocument,
  type OcrMarkdownProjectionOptions,
  type ProjectedMarkdownDocument,
  type ProjectedZipCropRequest,
} from './ocrMarkdownProjection';

export type OcrMarkdownZipExportErrorCode =
  | 'NO_USABLE_OUTPUT'
  | 'SOURCE_PDF_MISSING'
  | 'SOURCE_PDF_MISMATCH'
  | 'INVALID_REGION_GEOMETRY'
  | 'CROP_RASTERIZE_FAILED'
  | 'ABORTED';

export class OcrMarkdownZipExportError extends Error {
  public readonly code: OcrMarkdownZipExportErrorCode;
  public readonly failedRegionIds: string[];
  public readonly standaloneAvailable: boolean;

  public constructor(
    code: OcrMarkdownZipExportErrorCode,
    message: string,
    options: {
      failedRegionIds?: string[];
      standaloneAvailable?: boolean;
      cause?: unknown;
    } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'OcrMarkdownZipExportError';
    this.code = code;
    this.failedRegionIds = [...(options.failedRegionIds ?? [])];
    this.standaloneAvailable = options.standaloneAvailable ?? true;
  }
}

export interface OcrMarkdownZipCropAssetSummary {
  regionId: string;
  kind: OcrRegionExportMark;
  pageIndex: number;
  pageNumber: number;
  ordinal: number;
  assetPath: string;
  byteLength: number;
  width: number;
  height: number;
}

export interface OcrMarkdownZipExportProgress {
  completedCrops: number;
  totalCrops: number;
  currentCrop?: ProjectedZipCropRequest;
  peakLiveCropCount: number;
  peakLiveCropBytes: number;
}

export interface ExportOcrMarkdownZipInput {
  ocrResult?: OcrDocumentResult | null;
  regions?: OcrRegion[];
  corrections?: OcrCorrection[];
  pageGraph?: PageGraph<PageNode> | null;
  pdfBytes?: Uint8Array | null;
  sourceFingerprintMismatch?: boolean;
  projectionOptions?: Omit<
    OcrMarkdownProjectionOptions,
    'assetMode' | 'regions' | 'corrections' | 'pageGraph'
  >;
  fileBaseName?: string | null;
  isRunning?: boolean;
  signal?: AbortSignal;
  cropScale?: number;
  maxCanvasPixels?: number;
  useWorker?: boolean;
  workerClient?: Pick<OcrRasterWorkerClient, 'rasterizeRegion' | 'dispose'>;
  rasterizeCrop?: (input: {
    crop: ProjectedZipCropRequest;
    pdfBytes: Uint8Array;
    scale: number;
    maxCanvasPixels: number;
    signal?: AbortSignal;
  }) => Promise<{ imageBytes: Uint8Array; width?: number; height?: number } | Uint8Array>;
  onProgress?: (progress: OcrMarkdownZipExportProgress) => void;
}

export interface OcrMarkdownZipExportResult {
  fileName: string;
  isPartial: boolean;
  documentMarkdown: string;
  projection: ProjectedMarkdownDocument;
  zipBytes: Uint8Array;
  blob: Blob;
  zipSizeBytes: number;
  cropCount: number;
  cropAssets: OcrMarkdownZipCropAssetSummary[];
  peakLiveCropCount: number;
  peakLiveCropBytes: number;
  elapsedMs: number;
}

const DEFAULT_CROP_SCALE = 3.5;
const DEFAULT_MAX_CROP_CANVAS_PIXELS = 16_000_000;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new OcrMarkdownZipExportError(
      'ABORTED',
      'Markdown ZIP export was cancelled. Standalone .md download remains available.',
      { standaloneAvailable: true },
    );
  }
}

export function isPngByteHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  );
}

export function computeMarkdownZipCropScale(
  bbox: PdfRect,
  requestedScale = DEFAULT_CROP_SCALE,
  maxCanvasPixels = DEFAULT_MAX_CROP_CANVAS_PIXELS,
): number {
  const safeWidth = Math.max(1, Math.abs(bbox.width));
  const safeHeight = Math.max(1, Math.abs(bbox.height));
  const clampedTarget = Math.max(1.5, Math.min(4.5, requestedScale));
  const maxScaleForPixels = Math.sqrt(Math.max(1, maxCanvasPixels) / (safeWidth * safeHeight));
  return Math.max(1, Math.min(clampedTarget, maxScaleForPixels));
}

function formatCropKindLabel(kind: OcrRegionExportMark): string {
  if (kind === 'equation') return 'Equation';
  if (kind === 'figure') return 'Figure';
  return 'Complex table';
}

function formatRegionDescription(crop: ProjectedZipCropRequest): string {
  const kindLabel = formatCropKindLabel(crop.kind);
  const labelPart = crop.label?.trim() ? ` "${crop.label.trim()}"` : '';
  return `${kindLabel}${labelPart} (Page ${crop.pageNumber}, region ${crop.regionId})`;
}

function formatZipFileName(baseName: string | null | undefined, isPartial: boolean): string {
  const cleaned = (baseName ?? 'document')
    .replace(/\.pdf$/i, '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-');
  const safeBase = cleaned || 'document';
  return isPartial ? `${safeBase}-partial-markdown.zip` : `${safeBase}-markdown.zip`;
}

export async function exportOcrMarkdownZip(
  input: ExportOcrMarkdownZipInput,
): Promise<OcrMarkdownZipExportResult> {
  const startedMs = nowMs();
  throwIfAborted(input.signal);

  const regions = input.regions ?? [];
  const markedRegions = regions.filter((r) => Boolean(r.exportMark));

  let isPartial = false;
  assertOcrOutput(input.ocrResult);
  let effectiveOcrResult: OcrDocumentResult | null = input.ocrResult ?? null;

  if (effectiveOcrResult) {
    const coverage = resolveEffectiveOcrCoverage(effectiveOcrResult, {
      isRunning: input.isRunning,
    });
    if (coverage.downloadMode === 'disabled') {
      throw new OcrMarkdownZipExportError(
        'NO_USABLE_OUTPUT',
        'Markdown ZIP download is disabled until usable OCR output or marked regions are available.',
        { standaloneAvailable: false },
      );
    }
    isPartial = coverage.downloadMode === 'partial';
  } else {
    if (markedRegions.length === 0 || input.isRunning) {
      throw new OcrMarkdownZipExportError(
        'NO_USABLE_OUTPUT',
        'Markdown ZIP download requires completed OCR results or at least one marked export region.',
        { standaloneAvailable: false },
      );
    }
    effectiveOcrResult = {
      documentFingerprint: '',
      createdAt: new Date(0).toISOString(),
      engineId: 'tesseract-js',
      profileId: 'balanced',
      diagnostics: [],
      pages: [],
    };
  }

  const resolvedOcrResult: OcrDocumentResult = effectiveOcrResult;
  const projection = projectOcrToMarkdownDocument(resolvedOcrResult, {
    ...input.projectionOptions,
    assetMode: 'zip',
    corrections: input.corrections,
    regions,
    pageGraph: input.pageGraph,
  });

  if (!projection.markdown.trim() && projection.zipCrops.length === 0) {
    throw new OcrMarkdownZipExportError(
      'NO_USABLE_OUTPUT',
      'Projected Markdown output is empty; nothing to export.',
      { standaloneAvailable: false },
    );
  }

  const zipCrops = projection.zipCrops;
  const affectedRegionIds = zipCrops.map((c) => c.regionId);
  const firstCropListSummary = zipCrops.slice(0, 3).map(formatRegionDescription).join(', ');
  const moreSuffix = zipCrops.length > 3 ? `, and ${zipCrops.length - 3} more` : '';

  if (zipCrops.length > 0) {
    if (input.sourceFingerprintMismatch) {
      throw new OcrMarkdownZipExportError(
        'SOURCE_PDF_MISMATCH',
        `Cannot build Markdown ZIP because the loaded PDF does not match the restored OCR project; source crops could not be verified for ${firstCropListSummary}${moreSuffix}. Standalone .md download remains available.`,
        { failedRegionIds: affectedRegionIds, standaloneAvailable: true },
      );
    }

    if (!input.pdfBytes || input.pdfBytes.byteLength === 0) {
      throw new OcrMarkdownZipExportError(
        'SOURCE_PDF_MISSING',
        `Cannot build Markdown ZIP because the source PDF is not loaded for crop extraction (${firstCropListSummary}${moreSuffix}). Standalone .md download remains available.`,
        { failedRegionIds: affectedRegionIds, standaloneAvailable: true },
      );
    }

    const invalidGeometryCrops = zipCrops.filter(
      (crop) =>
        crop.geometryProvenance !== 'pdf-user-space-v2'
        || !Number.isFinite(crop.bbox.width)
        || !Number.isFinite(crop.bbox.height)
        || crop.bbox.width <= 0
        || crop.bbox.height <= 0,
    );
    if (invalidGeometryCrops.length > 0) {
      const invalidDesc = invalidGeometryCrops.map(formatRegionDescription).join(', ');
      throw new OcrMarkdownZipExportError(
        'INVALID_REGION_GEOMETRY',
        `Cannot extract source crops because region coordinates are missing PDF-space provenance or have invalid bounds for: ${invalidDesc}. Standalone .md download remains available.`,
        {
          failedRegionIds: invalidGeometryCrops.map((c) => c.regionId),
          standaloneAvailable: true,
        },
      );
    }
  }

  const zip = new JSZip();
  const normalizedMarkdown = projection.markdown.endsWith('\n')
    ? projection.markdown
    : `${projection.markdown}\n`;
  zip.file('document.md', normalizedMarkdown);

  const cropAssets: OcrMarkdownZipCropAssetSummary[] = [];
  let liveCropCount = 0;
  let peakLiveCropCount = 0;
  let peakLiveCropBytes = 0;

  let ownedWorkerClient: Pick<OcrRasterWorkerClient, 'rasterizeRegion' | 'dispose'> | undefined;
  let activeWorkerClient = input.workerClient;
  const shouldUseWorker =
    !input.rasterizeCrop
    && zipCrops.length > 0
    && (input.useWorker ?? typeof Worker !== 'undefined');

  if (shouldUseWorker && !activeWorkerClient) {
    try {
      ownedWorkerClient = createDefaultOcrRasterWorkerClient();
      activeWorkerClient = ownedWorkerClient;
    } catch {
      // Worker unavailable in constrained runtime; fall back sequentially on main thread.
      activeWorkerClient = undefined;
    }
  }

  const maxCanvasPixels = input.maxCanvasPixels ?? DEFAULT_MAX_CROP_CANVAS_PIXELS;

  try {
    for (let i = 0; i < zipCrops.length; i += 1) {
      const crop = zipCrops[i]!;
      throwIfAborted(input.signal);

      input.onProgress?.({
        completedCrops: i,
        totalCrops: zipCrops.length,
        currentCrop: crop,
        peakLiveCropCount,
        peakLiveCropBytes,
      });

      const scale = computeMarkdownZipCropScale(
        crop.bbox,
        input.cropScale ?? DEFAULT_CROP_SCALE,
        maxCanvasPixels,
      );

      let cropBytes: Uint8Array | null = null;
      let width = 0;
      let height = 0;

      liveCropCount += 1;
      peakLiveCropCount = Math.max(peakLiveCropCount, liveCropCount);

      try {
        if (input.rasterizeCrop) {
          const customOut = await input.rasterizeCrop({
            crop,
            pdfBytes: input.pdfBytes!,
            scale,
            maxCanvasPixels,
            signal: input.signal,
          });
          if (customOut instanceof Uint8Array) {
            cropBytes = customOut;
          } else {
            cropBytes = customOut.imageBytes;
            width = customOut.width ?? 0;
            height = customOut.height ?? 0;
          }
        } else {
          const pageInput = await rasterizeRegionForOcrWithOptionalWorker({
            pdfBytes: input.pdfBytes!,
            pageIndex: crop.pageIndex,
            region: crop.bbox,
            scale,
            maxCanvasPixels,
            mimeType: 'image/png',
            preprocessing: { mode: 'none' },
            useWorker: Boolean(activeWorkerClient),
            workerClient: activeWorkerClient,
            disposeClientAfterRun: false,
            signal: input.signal,
          });
          cropBytes = pageInput.imageBytes;
          width = pageInput.rasterWidth ?? pageInput.width ?? 0;
          height = pageInput.rasterHeight ?? pageInput.height ?? 0;
        }

        throwIfAborted(input.signal);

        if (!cropBytes || !isPngByteHeader(cropBytes)) {
          throw new Error('Rasterizer returned empty or invalid PNG image bytes.');
        }

        peakLiveCropBytes = Math.max(peakLiveCropBytes, cropBytes.byteLength);

        zip.file(crop.assetPath, cropBytes);
        cropAssets.push({
          regionId: crop.regionId,
          kind: crop.kind,
          pageIndex: crop.pageIndex,
          pageNumber: crop.pageNumber,
          ordinal: crop.ordinal,
          assetPath: crop.assetPath,
          byteLength: cropBytes.byteLength,
          width,
          height,
        });
      } catch (err) {
        if (err instanceof OcrMarkdownZipExportError) {
          throw err;
        }
        if ((err as { name?: string })?.name === 'AbortError' || input.signal?.aborted) {
          throw new OcrMarkdownZipExportError(
            'ABORTED',
            'Markdown ZIP export was cancelled. Standalone .md download remains available.',
            { failedRegionIds: [crop.regionId], standaloneAvailable: true, cause: err },
          );
        }
        const reason = err instanceof Error ? err.message : String(err);
        throw new OcrMarkdownZipExportError(
          'CROP_RASTERIZE_FAILED',
          `Cannot build Markdown ZIP because cropping failed for ${formatRegionDescription(crop)}: ${reason}. Standalone .md download remains available.`,
          {
            failedRegionIds: [crop.regionId],
            standaloneAvailable: true,
            cause: err,
          },
        );
      } finally {
        cropBytes = null;
        liveCropCount = Math.max(0, liveCropCount - 1);
      }
    }

    throwIfAborted(input.signal);

    input.onProgress?.({
      completedCrops: zipCrops.length,
      totalCrops: zipCrops.length,
      peakLiveCropCount,
      peakLiveCropBytes,
    });

    const zipBytes = await zip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    throwIfAborted(input.signal);

    const blobBuffer = new Uint8Array(zipBytes.byteLength);
    blobBuffer.set(zipBytes);
    const blob = new Blob([blobBuffer], { type: 'application/zip' });

    return {
      fileName: formatZipFileName(input.fileBaseName, isPartial),
      isPartial,
      documentMarkdown: normalizedMarkdown,
      projection,
      zipBytes,
      blob,
      zipSizeBytes: zipBytes.byteLength,
      cropCount: cropAssets.length,
      cropAssets,
      peakLiveCropCount,
      peakLiveCropBytes,
      elapsedMs: Math.max(0, nowMs() - startedMs),
    };
  } finally {
    if (ownedWorkerClient) {
      ownedWorkerClient.dispose();
    }
  }
}
