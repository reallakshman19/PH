import type { ChartDraft } from '../chart/manualChart';
import type { PdfRect } from '../writer-v2/types';
import type { PageId } from '../pages/types';
import type { OcrPreprocessingMode } from './preprocessing/ocrImagePreprocessor';
import type {
  OcrAnyBlock,
  OcrDiagnostic,
  OcrDocumentResult,
  OcrPageResult,
} from './types';

export type OcrRegionMode =
  | 'text'
  | 'table'
  | 'note'
  | 'review'
  | 'metadata';

export type OcrRegionExportMark =
  | 'equation'
  | 'figure'
  | 'complex-table';

export type OcrRegionImageCleanup = OcrPreprocessingMode | 'page-settings' | 'faint';

export function isOcrRegionImageCleanup(value: unknown): value is OcrRegionImageCleanup {
  return value === 'page-settings' || value === 'faint' || value === 'none' || value === 'contrast'
    || value === 'sauvola' || value === 'unsharp-sauvola';
}

export interface OcrRegion {
  id: string;
  /**
   * Proves the producer intentionally stored unrotated PDF user-space
   * coordinates. Historical v1 files omit this field: their top/bottom
   * origin cannot be reconstructed from numeric bbox values alone.
   */
  geometryProvenance?: 'pdf-user-space-v2';
  documentFingerprint: string;
  pageId?: PageId;
  pageIndex: number;
  bbox: PdfRect;
  mode: OcrRegionMode;
  exportMark?: OcrRegionExportMark;
  imageCleanup?: OcrRegionImageCleanup;
  chartDraft?: ChartDraft;
  reviewedLatex?: string;
  latexConfirmed?: boolean;
  latexConfirmedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateOcrRegionInput {
  id: string;
  geometryProvenance?: 'pdf-user-space-v2';
  documentFingerprint: string;
  pageId?: PageId;
  pageIndex: number;
  bbox: PdfRect;
  mode: OcrRegionMode;
  exportMark?: OcrRegionExportMark;
  imageCleanup?: OcrRegionImageCleanup;
  reviewedLatex?: string;
  latexConfirmed?: boolean;
  latexConfirmedAt?: string;
  now?: string;
}

export interface OcrRegionResult {
  recognitionEngineId?: string;
  region: OcrRegion;
  pageResult: OcrPageResult;
  blocks: OcrAnyBlock[];
  text: string;
  confidence: number;
  diagnostics: OcrDiagnostic[];
}

export interface OcrRegionValidationResult {
  valid: boolean;
  diagnostics: OcrDiagnostic[];
}

export function createOcrRegion(
  input: CreateOcrRegionInput,
): OcrRegion {
  const now = input.now ?? new Date().toISOString();
  const hasExplicitConfirmedLatex = Boolean(
    input.exportMark === 'equation'
    && input.latexConfirmed === true
    && input.reviewedLatex?.trim(),
  );

  return {
    id: input.id,
    ...(input.geometryProvenance ? { geometryProvenance: input.geometryProvenance } : {}),
    documentFingerprint: input.documentFingerprint,
    ...(input.pageId ? { pageId: input.pageId } : {}),
    pageIndex: input.pageIndex,
    bbox: normalizeRect(input.bbox),
    mode: input.mode,
    ...(input.exportMark ? { exportMark: input.exportMark } : {}),
    ...(input.imageCleanup !== undefined ? { imageCleanup: input.imageCleanup } : {}),
    ...(input.reviewedLatex !== undefined ? { reviewedLatex: input.reviewedLatex } : {}),
    ...(input.exportMark === 'equation' || input.latexConfirmed !== undefined
      ? { latexConfirmed: hasExplicitConfirmedLatex }
      : {}),
    ...(hasExplicitConfirmedLatex
      ? { latexConfirmedAt: input.latexConfirmedAt ?? now }
      : {}),
    createdAt: now,
    updatedAt: now,
  };
}

export function updateOcrRegionImageCleanup(
  region: OcrRegion,
  imageCleanup: OcrRegionImageCleanup | undefined,
  now = new Date().toISOString(),
): OcrRegion {
  const next = { ...region, updatedAt: now };
  if (imageCleanup === undefined) {
    delete next.imageCleanup;
  } else {
    next.imageCleanup = imageCleanup;
  }
  return next;
}

export function updateOcrRegionExportMark(
  region: OcrRegion,
  exportMark: OcrRegionExportMark | undefined,
  now = new Date().toISOString(),
): OcrRegion {
  const nextMode: OcrRegionMode =
    exportMark === 'complex-table'
      ? 'table'
      : exportMark
        ? 'review'
        : region.mode;
  const next: OcrRegion = {
    ...region,
    mode: nextMode,
    updatedAt: now,
  };
  if (exportMark) {
    next.exportMark = exportMark;
    if (exportMark !== 'equation') {
      delete next.latexConfirmed;
      delete next.latexConfirmedAt;
    } else if (next.latexConfirmed === undefined) {
      next.latexConfirmed = false;
    }
  } else {
    delete next.exportMark;
    delete next.latexConfirmed;
    delete next.latexConfirmedAt;
  }
  return next;
}

export function updateOcrRegionLatexDraft(
  region: OcrRegion,
  reviewedLatex: string,
  now = new Date().toISOString(),
): OcrRegion {
  const next: OcrRegion = {
    ...region,
    exportMark: region.exportMark ?? 'equation',
    reviewedLatex,
    latexConfirmed: false,
    updatedAt: now,
  };
  delete next.latexConfirmedAt;
  return next;
}

export function confirmOcrRegionLatex(
  region: OcrRegion,
  reviewedLatex: string,
  now = new Date().toISOString(),
): OcrRegion {
  const trimmed = reviewedLatex.trim();
  if (!trimmed) {
    return updateOcrRegionLatexDraft(region, reviewedLatex, now);
  }
  return {
    ...region,
    exportMark: 'equation',
    reviewedLatex: trimmed,
    latexConfirmed: true,
    latexConfirmedAt: now,
    updatedAt: now,
  };
}

export function isOcrRegionResolvedEquation(region: OcrRegion): boolean {
  return (
    region.exportMark === 'equation'
    && region.latexConfirmed === true
    && Boolean(region.reviewedLatex?.trim())
  );
}

export function findOcrEquationDraftForRegion(region: OcrRegion, result: OcrDocumentResult | null): string | undefined {
  if (region.geometryProvenance !== 'pdf-user-space-v2' || result?.documentFingerprint !== region.documentFingerprint) {
    return undefined;
  }
  const page = result.pages.find((candidate) => region.pageId && candidate.pageId
    ? candidate.pageId === region.pageId : candidate.pageIndex === region.pageIndex);
  if (page?.geometryProvenance !== 'pdf-user-space-v2') return undefined;
  const selection = region.bbox;
  const matches = page.blocks.filter((block) => {
    if (block.type !== 'equation' || block.latexVerified !== false || block.verificationStatus !== 'draft' || !block.latex?.trim()) {
      return false;
    }
    const bounds = block.bbox ?? block.rect;
    const overlap = Math.max(0, Math.min(selection.x + selection.width, bounds.x + bounds.width) - Math.max(selection.x, bounds.x))
      * Math.max(0, Math.min(selection.y + selection.height, bounds.y + bounds.height) - Math.max(selection.y, bounds.y));
    const union = selection.width * selection.height + bounds.width * bounds.height - overlap;
    return union > 0 && overlap / union >= 0.5;
  });
  return matches.length === 1 ? matches[0].latex?.trim() : undefined;
}

export function validateOcrRegion(
  region: OcrRegion,
  page: {
    pageIndex: number;
    width: number;
    height: number;
    region?: PdfRect;
  },
): OcrRegionValidationResult {
  const diagnostics: OcrDiagnostic[] = [];

  if (!region.id) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_RESULT',
      pageIndex: region.pageIndex,
      message: 'OCR region has missing id.',
    });
  }

  if (!region.documentFingerprint) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_RESULT',
      pageIndex: region.pageIndex,
      message: 'OCR region has missing documentFingerprint.',
    });
  }

  if (region.pageIndex !== page.pageIndex) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_RESULT',
      pageIndex: region.pageIndex,
      message: 'OCR region pageIndex does not match page.',
    });
  }

  if (region.bbox.width <= 0 || region.bbox.height <= 0) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_RESULT',
      pageIndex: region.pageIndex,
      targetId: region.id,
      message: 'OCR region has invalid width/height.',
    });
  }

  const effectiveWidth = page.region
    ? Math.max(page.width, page.region.x + page.region.width)
    : page.width;

  const effectiveHeight = page.region
    ? Math.max(page.height, page.region.y + page.region.height)
    : page.height;

  const inside =
    region.bbox.x >= 0 &&
    region.bbox.y >= 0 &&
    region.bbox.width >= 0 &&
    region.bbox.height >= 0 &&
    region.bbox.x + region.bbox.width <= effectiveWidth &&
    region.bbox.y + region.bbox.height <= effectiveHeight;

  if (!inside) {
    diagnostics.push({
      level: 'error',
      code: 'OUT_OF_PAGE_BBOX',
      pageIndex: region.pageIndex,
      targetId: region.id,
      message: 'OCR region bbox is outside page bounds.',
    });
  }

  return {
    valid: !diagnostics.some((diagnostic) => diagnostic.level === 'error'),
    diagnostics,
  };
}

export function clampOcrRegionToPage(
  region: OcrRegion,
  page: {
    width: number;
    height: number;
  },
): OcrRegion {
  const x = clamp(region.bbox.x, 0, page.width);
  const y = clamp(region.bbox.y, 0, page.height);
  const right = clamp(region.bbox.x + region.bbox.width, 0, page.width);
  const top = clamp(region.bbox.y + region.bbox.height, 0, page.height);

  return {
    ...region,
    bbox: {
      x,
      y,
      width: Math.max(0, right - x),
      height: Math.max(0, top - y),
    },
    updatedAt: new Date().toISOString(),
  };
}

export function filterOcrBlocksInsideRegion(
  pageResult: OcrPageResult,
  region: OcrRegion,
): OcrAnyBlock[] {
  const isCropped =
    pageResult.width !== undefined &&
    pageResult.height !== undefined &&
    Math.abs(pageResult.width - region.bbox.width) < 1.0 &&
    Math.abs(pageResult.height - region.bbox.height) < 1.0;

  if (isCropped) {
    return pageResult.blocks;
  }

  return pageResult.blocks.filter((block) =>
    rectIntersects(region.bbox, block.bbox ?? block.rect),
  );
}

export function createOcrRegionResult(input: {
  region: OcrRegion;
  pageResult: OcrPageResult;
  blocks?: OcrAnyBlock[];
}): OcrRegionResult {
  const blocks = input.blocks ?? filterOcrBlocksInsideRegion(
    input.pageResult,
    input.region,
  );

  const text = blocks
    .map((block) => block.text)
    .filter(Boolean)
    .join('\n')
    .trim();

  const confidence = averageConfidence(
    blocks.map((block) => block.confidence),
  );

  return {
    region: input.region,
    pageResult: input.pageResult,
    blocks,
    text,
    confidence,
    diagnostics: [],
  };
}

function normalizeRect(rect: PdfRect): PdfRect {
  const x1 = Math.min(rect.x, rect.x + rect.width);
  const x2 = Math.max(rect.x, rect.x + rect.width);
  const y1 = Math.min(rect.y, rect.y + rect.height);
  const y2 = Math.max(rect.y, rect.y + rect.height);

  return {
    x: x1,
    y: y1,
    width: x2 - x1,
    height: y2 - y1,
  };
}

function rectIntersects(a: PdfRect, b: PdfRect): boolean {
  const ax2 = a.x + a.width;
  const ay2 = a.y + a.height;
  const bx2 = b.x + b.width;
  const by2 = b.y + b.height;

  return a.x < bx2
    && ax2 > b.x
    && a.y < by2
    && ay2 > b.y;
}

function averageConfidence(values: (number | undefined)[]): number {
  const finite = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

  if (finite.length === 0) {
    return 0;
  }

  const average = finite.reduce((sum, value) => sum + value, 0) / finite.length;

  return Math.round(average * 1000) / 1000;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}
