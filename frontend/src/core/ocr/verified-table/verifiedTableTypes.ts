import type { OcrPreprocessingOptions } from '../preprocessing/ocrImagePreprocessor';
import type { DraftRect } from './verifiedTableGeometry';
import type { FieldEvidence } from './verifiedTableFieldEvidence';

export const VERIFIED_TABLE_MAX_PIXELS = 10_000_000;

export interface VerifiedTableOptions {
  comparePaddle?: boolean;
  cellPreprocessing?: OcrPreprocessingOptions;
  languageHints?: readonly string[];
  /** Optional single-cell reread; the original crop is used unless explicitly adjusted. */
  reread?: { cellId:string; sourceRect?:DraftRect };
}

export interface VerifiedTableCell {
  id: string;
  /** Candidate only. Confirming any value, including an empty one, is a user action. */
  text: string;
  /** Rect in original selected raster pixels, before deskew or contrast changes. */
  sourceRect: DraftRect;
  status: 'candidate' | 'review-required' | 'unread' | 'blank';
  alternatives?: string[];
  evidence?: FieldEvidence;
  /** Original Tesseract pass, using the same raster as the Paddle comparison. */
  tesseractText?: string;
  paddleText?: string;
}

export interface VerifiedTableDraft {
  width: number;
  height: number;
  rows: VerifiedTableCell[][];
  recognitionStatus: 'complete' | 'partial' | 'unavailable';
  comparisonStatus?: 'complete' | 'partial' | 'unavailable';
}

export type VerifiedTableWorkerMessage =
  | { kind: 'result'; draft: VerifiedTableDraft | null }
  | { kind: 'error'; message: string };
