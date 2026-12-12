import type { PdfRect } from '../../writer-v2/types';
import type { OcrAffineTransform, OcrDocumentResult, OcrPageResult } from '../types';
import type { OcrProfile } from '../ocrProfiles';

export interface OcrEnginePageInput {
  pageIndex: number;
  /** Empty only for native-text passthrough or an unavailable raster. */
  imageBytes: Uint8Array;
  width: number;
  height: number;

  /**
   * Optional region in PDF/page coordinates.
   * When omitted, engine should OCR the full page image.
   */
  region?: PdfRect;

  /** Actual OCR image pixel width/height, distinct from PDF-point dimensions. */
  rasterWidth?: number;
  rasterHeight?: number;
  /** Advisory only: nonuniform scan geometry is not treated as an affine rotation. */
  scanOrientationWarning?:string;
  /** Corrected raster uses the same frame dimensions; restore source ownership after recognition. */
  scanBoundaryCorrection?:import('../preprocessing/scanSourceGeometry').ScanBoundaryCorrection;

  /** Length of native embedded text extracted from digital PDF stream. */
  embeddedTextLength?: number;

  /** Extracted native PDF text. A mixed page still requires OCR for raster content. */
  nativePageResult?: OcrPageResult;

  /** True when the PDF source page was verified to contain no visible text, vector, or image content. */
  isBlank?: boolean;

  /**
   * Affine transform from OCR image pixel coordinates (top-left origin)
   * to the original PDF user space: [a, b, c, d, e, f].
   *
   * pdfX = a * pixelX + c * pixelY + e
   * pdfY = b * pixelX + d * pixelY + f
   */
  pixelToPdfTransform?: OcrAffineTransform;

  /**
   * Full page's scale-one PDF.js viewport transform `[a, b, c, d, e, f]`
   * mapping unrotated PDF user space to top-origin display space.
   * Captured from full-page `scale=1` viewport even when `region` is cropped.
   */
  viewportTransform?: OcrAffineTransform;
}

export interface OcrEngineInput {
  documentFingerprint: string;
  pages: OcrEnginePageInput[];
  profile: OcrProfile;
  abortSignal?: AbortSignal;
}

export interface OcrEngine {
  id: string;
  label: string;
  supportsTables: boolean;
  supportsLayout: boolean;
  supportsSearchablePdf: boolean;
  recognize(input: OcrEngineInput): Promise<OcrDocumentResult>;
}

export interface OcrEngineRegistry {
  getEngine(engineId: string): OcrEngine | null;
  listEngines(): OcrEngine[];
}
