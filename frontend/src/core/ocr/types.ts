import type { PdfRect } from '../writer-v2/types';
export type { PdfRect };
import type { PageId } from '../pages/types';
import type { OcrJob } from './ocrJobTypes';
import type { OcrCorrectionTargetType } from './ocrCorrections';

export type { OcrJob };

export type OcrPageType =
  | 'bornDigital'
  | 'scanned'
  | 'mixed'
  | 'imageHeavy'
  | 'tableHeavy'
  | 'formHeavy'
  | 'engineeringDrawing'
  | 'unknown';

export type OcrBlockType =
  | 'paragraph'
  | 'heading'
  | 'list'
  | 'table'
  | 'figure'
  | 'caption'
  | 'formField'
  | 'stamp'
  | 'titleBlock'
  | 'revisionTable'
  | 'text'
  | 'equation'
  | 'unknown';

export type OcrPageStatus =
  | 'success'
  | 'partial'
  | 'failed'
  | 'skipped'
  | 'complete'
  | 'running'
  | 'queued';

export type OcrDiagnosticLevel =
  | 'info'
  | 'warning'
  | 'error';

export type OcrDiagnosticCode =
  | 'PAGE_SKIPPED_BORN_DIGITAL'
  | 'OCR_NATIVE_RASTER_SKIPPED'
  | 'LOW_CONFIDENCE_WORDS'
  | 'OCR_ENGINE_FAILED'
  | 'OCR_ENGINEERING_LITERAL_REVIEW'
  | 'OUT_OF_PAGE_BBOX'
  | 'EMPTY_TEXT'
  | 'TABLE_EXTRACTION_PARTIAL'
  | 'OCR_NATIVE_RENDER_DISAGREEMENT'
  | 'UNSUPPORTED_LANGUAGE'
  | 'CORRECTION_APPLIED'
  | 'INVALID_OCR_RESULT'
  | 'MOCK_ENGINE_USED'
  | 'OCR_REGION_RASTERIZED'
  | 'OCR_MIXED_IMAGE_REGIONS'
  | 'OCR_MIXED_IMAGE_NO_TEXT'
  | 'OCR_MIXED_FULL_PAGE_FALLBACK'
  | 'OCR_MIXED_SCAN_INCOMPLETE'
  | 'PAGE_KNOWN_BLANK'
  | 'OCR_BATCH_TIMED_OUT'
  | 'OCR_COVERAGE_UNVERIFIED'
  // Final integration codes
  | 'OCR_FINAL_EXECUTION_PLAN_READY'
  | 'OCR_FINAL_EXECUTION_PLAN_FAILED'
  | 'OCR_FINAL_BATCH_PLAN_READY'
  | 'OCR_FINAL_BATCH_RUN_STARTED'
  | 'OCR_FINAL_BATCH_TIMEOUT_BUDGET'
  | 'OCR_FINAL_BATCH_RUN_COMPLETED'
  | 'OCR_FINAL_RESULT_MERGED'
  | 'OCR_FINAL_NO_RESULTS'
  | 'OCR_FINAL_CANCELLED'
  // Pipeline mode codes
  | 'OCR_PIPELINE_MODE_READY'
  | 'OCR_PIPELINE_WORKER_UNAVAILABLE'
  | 'OCR_PIPELINE_RASTER_WORKER_UNAVAILABLE'
  | 'OCR_PIPELINE_FALLBACK_TO_MAIN'
  // Pipeline batch planning codes
  | 'OCR_PIPELINE_BATCH_READY'
  | 'OCR_PIPELINE_BATCH_EMPTY'
  | 'OCR_PIPELINE_EXPLICIT_PAGES_USED'
  | 'OCR_PIPELINE_PLACEHOLDER_PAGES_USED'
  | 'OCR_PIPELINE_MAIN_RASTER_USED'
  | 'OCR_PIPELINE_WORKER_RASTER_USED'
  | 'OCR_PIPELINE_BATCH_SIZE_NORMALIZED';

export interface OcrDiagnostic {
  level: OcrDiagnosticLevel;
  pageId?: PageId;
  code: OcrDiagnosticCode;
  message: string;
  pageIndex?: number;
  targetId?: string;
  correctionId?: string;
  correctionTargetType?: OcrCorrectionTargetType;
}

export interface OcrWord {
  /** Corrected analysis plane, not a physical source location. */
  scanAnalysisBox?:PdfRect;
  /** Positioned raster observations; original literal survives correction. */
  rasterEvidence?:import('./engines/rasterSymbolEvidence').RasterWordEvidence;
  source?: 'native-pdf';
  id: string;
  pageId?: PageId;
  pageIndex: number;
  text: string;
  normalizedText: string;
  /** Measured raster script hypothesis; raw reading remains authoritative until correction. */
  engineeringScriptAlternative?:import('./engines/engineeringScriptGeometry').EngineeringScriptAlternative;
  confidence: number;
  bbox: PdfRect;
  lineId?: string;
  blockId?: string;
}

export interface OcrLine {
  /** Corrected analysis plane, not a physical source location. */
  scanAnalysisBox?:PdfRect;
  /** Estimated OCR baseline, deliberately separate from native glyph baseline. */
  rasterBaseline?:import('./engines/rasterSymbolEvidence').RasterLineBaseline;
  source?: 'native-pdf';
  /** Measured PDF user-space baseline and writing axis; not an ink-box edge. */
  nativeBaseline?: {origin:[number,number];axis:[number,number]};
  id: string;
  pageId?: PageId;
  pageIndex: number;
  text: string;
  confidence: number;
  bbox: PdfRect;
  wordIds: string[];
  blockId?: string;
  
  // Compatibility field:
  rect?: PdfRect;
}

export interface NativeOcrTextRun {text:string; fontSizePt?:number; fontFamily?:string; bold?:boolean; italic?:boolean}

export interface OcrBaseBlock {
  /** Corrected analysis plane, not a physical source location. */
  scanAnalysisBox?:PdfRect;
  id: string;
  pageId?: PageId;
  pageIndex?: number;
  bbox?: PdfRect;
  text?: string;
  confidence?: number;
  lineIds?: string[];
  wordIds?: string[];
  rows?: OcrTableRow[];

  // Compatibility fields:
  rect: PdfRect;
  latex?: string;
  latexVerified?: boolean;
  verificationStatus?: 'unverified' | 'draft' | 'confirmed';
  /** Measured native typography; semantic classification remains editable. */
  nativeFontSizePt?:number;
  /** Native measured inline text segments. Concatenation must equal block.text. */
  nativeTextRuns?: NativeOcrTextRun[];
  headingLevel?:1|2|3|4|5|6;
  source?: string;
  /** A raster block contained in a verified painted-image placement. */
  sourceImageOrdinal?: number;
}

export interface OcrBlock extends OcrBaseBlock {
  type: OcrBlockType;
}

export interface OcrTableBlock extends OcrBaseBlock {
  type: 'table';
  rows: OcrTableRow[];
  readingWarnings?: string[];
  /** Inferred row bounds are text-ink bands, not measured ruling edges. */
  rowGeometry?:'ink-bands';
}

export interface OcrTableRow {
  id: string;
  cells: OcrTableCell[];
}

export interface OcrTableCell {
  /** Acquisition-time alternate numeric reading, with original literal and measured separator observations. */
  rasterNumericAlternative?:import('./engines/normalizedCellEvidence').NumericCellAlternative;
  /** Advisory observation of the prepared raster interior; never a verified blank. */
  rasterInkKind?:'quiet-interior'|'visible-ink'|'uncertain';
  /** Corrected analysis plane, not a physical source location. */
  scanAnalysisBox?:PdfRect;
  id: string;
  /** Measured native run identities; scoped to the immutable page revision. */
  sourceRunIds?: string[];
  /** Recognized word identities in physical cell reading order. */
  wordIds?:string[];
  /** Render reconciliation removed the stored reading, not the physical cell. */
  sourceVisibility?:'suppressed'|'raster-recovered';
  /** Display-space leading clearance of a measured single-line OCR cell. */
  inferredInkLeft?:number;
  /** Source appearance from measured native paint, not a guessed header style. */
  sourceStyle?: import('../writer-v2/types').WriterTableCellStyle;
  /** Source text with measured script formatting; concatenated runs equal text. */
  runs?: import('../../../packages/table-pro/src/content.js').TextRun[];
  text: string;
  confidence: number;
  bbox: PdfRect;
  rowSpan?: number;
  colSpan?: number;
}

export type OcrAnyBlock = OcrBlock | OcrTableBlock;

export type OcrAffineTransform = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface OcrPageResult {
  /** Alternate numeric fraction observations; raw page words remain authoritative for OCR review. */
  rasterNumericFractions?:import('./engines/numericFractionEvidence').RasterNumericFractionEvidence[];
  scanBoundaryCorrection?:import('./preprocessing/scanSourceGeometry').ScanBoundaryCorrection;
  status: OcrPageStatus;
  /** Source ownership and order already established by common page structure. */
  structureReadingOrder?:boolean;
  /** Original PDF reading references whose visible projection lacks paint evidence. No stored text. */
  nativeStoredReadingReferences?: import('./nativeStoredReadingRefs').NativeStoredReadingReference[];
  /** Verified PDF-user-space painted image footprints, not decoded asset IDs. Distinct placements are retained. */
  sourceImageRegions?: PdfRect[];
  /** Rectified image footprints, indexed by physical sourceImageRegions.
   * Source geometry is revalidated before Word layout uses this projection. */
  scanAnalysisImageRegions?: PdfRect[];
  /** Bounding boxes are in fixed unrotated source PDF user space. */
  geometryProvenance?: 'pdf-user-space-v2';
  /** Full page's scale-one PDF.js viewport transform `[a, b, c, d, e, f]` mapping PDF user space to top-origin display space. */
  viewportTransform?: OcrAffineTransform;
  /** Canonical PDF page identity; optional for legacy/engine output. */
  pageId?: PageId;
  /** Zero-based execution/render coordinate derived from PageGraph. */
  pageIndex?: number;
  pageType?: OcrPageType;
  orientationDeg?: number;
  languageHints?: string[];
  width?: number;
  height?: number;
  isBlankPage?: boolean;
  words?: OcrWord[];
  /** Recognized text whose engine supplied no usable physical word position. */
  unlocatedText?: string[];
  lines?: OcrLine[];
  blocks: OcrAnyBlock[];
  diagnostics?: OcrDiagnostic[];

  // Compatibility fields:
  pageNumber: number;
  language?: string;
  warnings?: string[];
  confidence?: number;
}

export interface OcrReviewFocus {
  documentFingerprint: string;
  pageId?: PageId;
  pageIndex: number;
  bbox: PdfRect;
  targetId: string;
  source: 'lowConfidence' | 'search' | 'region';
  label?: string;
  requestedAt: number;
}

export type OcrRunScope = 'all' | 'current' | 'selected';

export type OcrCoverageOutcomeStatus =
  | 'completed'
  | 'blank'
  | 'failed'
  | 'timed-out'
  | 'cancelled'
  | 'pending';

export type OcrCoverageSourceKind =
  | 'ocr'
  | 'native-text'
  | 'blank-page'
  | 'none';

export type OcrCoverageVerificationReason =
  | 'verified'
  | 'page-set-changed'
  | 'legacy-predates-coverage';

export interface OcrPageCoverageEntry {
  pageId?: PageId;
  pageIndex: number;
  pageNumber: number;
  status: OcrCoverageOutcomeStatus;
  sourceKind: OcrCoverageSourceKind;
  usableOutput: boolean;
  errorMessage?: string;
  attempts?: number;
}

export interface OcrDocumentCoverageCounts {
  requested: number;
  completed: number;
  blank: number;
  failed: number;
  timedOut: number;
  cancelled: number;
  pending: number;
  incomplete: number;
  usable: number;
}

export interface OcrDocumentCoverage {
  schemaVersion: 1;
  documentFingerprint: string;
  revisionId?: string | null;
  scope: OcrRunScope;
  requestedPageIndexes: number[];
  requestedPageIds?: Array<PageId | null>;
  verified: boolean;
  verificationReason?: OcrCoverageVerificationReason;
  outcomes: OcrPageCoverageEntry[];
  counts: OcrDocumentCoverageCounts;
  terminalState: 'running' | 'completed' | 'partial' | 'failed' | 'cancelled';
}

export interface OcrDocumentResult {
  documentFingerprint: string;
  createdAt: string;
  engineId: string;
  profileId: string;
  pages: OcrPageResult[];
  diagnostics: OcrDiagnostic[];
  coverage?: OcrDocumentCoverage;
}

export interface OcrValidationResult {
  valid: boolean;
  diagnostics: OcrDiagnostic[];
}

// Compatibility types:
export type OcrStatus = OcrPageStatus;
export interface OcrRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface OcrResultsByPage {
  [pageNumber: number]: OcrPageResult;
}

export function normalizeOcrText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function clampOcrConfidence(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(1, value));
}

export function isRectInsidePage(
  rect: PdfRect,
  page: { width?: number; height?: number },
): boolean {
  const w = page.width ?? 0;
  const h = page.height ?? 0;
  return rect.x >= 0
    && rect.y >= 0
    && rect.width >= 0
    && rect.height >= 0
    && rect.x + rect.width <= w
    && rect.y + rect.height <= h;
}

export function validateOcrPageResult(
  page: OcrPageResult,
): OcrValidationResult {
  const diagnostics: OcrDiagnostic[] = [];
  const width = page.width ?? 0;
  const height = page.height ?? 0;

  if (width <= 0 || height <= 0) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_RESULT',
      pageIndex: page.pageIndex,
      message: 'OCR page result has invalid page dimensions.',
    });
  }

  const words = page.words ?? [];
  const lines = page.lines ?? [];
  const blocks = page.blocks;

  for (const word of words) {
    if (!word.id) {
      diagnostics.push({
        level: 'error',
        code: 'INVALID_OCR_RESULT',
        pageIndex: page.pageIndex,
        message: 'OCR word has missing id.',
      });
    }

    if (!word.text.trim()) {
      diagnostics.push({
        level: 'warning',
        code: 'EMPTY_TEXT',
        pageIndex: page.pageIndex,
        targetId: word.id,
        message: 'OCR word has empty text.',
      });
    }

    if (word.confidence < 0 || word.confidence > 1) {
      diagnostics.push({
        level: 'error',
        code: 'INVALID_OCR_RESULT',
        pageIndex: page.pageIndex,
        targetId: word.id,
        message: 'OCR word confidence is outside 0–1 range.',
      });
    }

    if (!isRectInsidePage(word.bbox, page)) {
      diagnostics.push({
        level: 'error',
        code: 'OUT_OF_PAGE_BBOX',
        pageIndex: page.pageIndex,
        targetId: word.id,
        message: 'OCR word bbox is outside page bounds.',
      });
    }
  }

  for (const line of lines) {
    if (!isRectInsidePage(line.bbox, page)) {
      diagnostics.push({
        level: 'error',
        code: 'OUT_OF_PAGE_BBOX',
        pageIndex: page.pageIndex,
        targetId: line.id,
        message: 'OCR line bbox is outside page bounds.',
      });
    }
  }

  for (const block of blocks) {
    if (block.bbox && !isRectInsidePage(block.bbox, page)) {
      diagnostics.push({
        level: 'error',
        code: 'OUT_OF_PAGE_BBOX',
        pageIndex: page.pageIndex,
        targetId: block.id,
        message: 'OCR block bbox is outside page bounds.',
      });
    }
  }

  return {
    valid: !diagnostics.some((diagnostic) => diagnostic.level === 'error'),
    diagnostics,
  };
}

export function validateOcrDocumentResult(
  document: OcrDocumentResult,
): OcrValidationResult {
  const diagnostics = document.pages.flatMap((page) =>
    validateOcrPageResult(page).diagnostics,
  );

  if (!document.documentFingerprint) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_RESULT',
      message: 'OCR document result has missing documentFingerprint.',
    });
  }

  if (!document.engineId) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_RESULT',
      message: 'OCR document result has missing engineId.',
    });
  }

  if (!document.profileId) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_RESULT',
      message: 'OCR document result has missing profileId.',
    });
  }

  return {
    valid: !diagnostics.some((diagnostic) => diagnostic.level === 'error'),
    diagnostics,
  };
}

export type {
  OcrCorrection,
  OcrCorrectionTargetType,
} from './ocrCorrections';
