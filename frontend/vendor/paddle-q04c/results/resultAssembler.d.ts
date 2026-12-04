import type { RasterPage } from '../contracts/pipelineTypes';
import { type Rect, type Affine } from '../geometry/homography';
import { type NeuralRasterEvidence } from '../pipeline/neuralRasterPipeline';
import { type PageGeometry } from './pdfGeometry';
/** Internal structural projection of the existing public OCR contract. Not a replacement for types.ts. */
export interface ReviewWord {
    id: string;
    pageIndex: number;
    text: string;
    normalizedText: string;
    confidence: number;
    bbox: Rect;
    lineId: string;
    blockId: string;
}
export interface ReviewLine {
    id: string;
    pageIndex: number;
    text: string;
    confidence: number;
    bbox: Rect;
    rect: Rect;
    wordIds: string[];
    blockId: string;
}
export interface ReviewBlock {
    id: string;
    pageIndex: number;
    type: 'text';
    text: string;
    confidence: number;
    bbox: Rect;
    rect: Rect;
    wordIds: string[];
    lineIds: string[];
}
export interface ReviewDiagnostic {
    level: 'warning' | 'error';
    code: 'OCR_COVERAGE_UNVERIFIED' | 'EMPTY_TEXT' | 'OCR_ENGINE_FAILED';
    message: string;
    pageIndex: number;
}
export interface ReviewPage {
    pageIndex: number;
    pageNumber: number;
    pageType: 'scanned';
    status: 'partial' | 'failed';
    geometryProvenance: 'pdf-user-space-v2';
    viewportTransform: Affine;
    width: number;
    height: number;
    words: ReviewWord[];
    lines: ReviewLine[];
    blocks: ReviewBlock[];
    diagnostics: ReviewDiagnostic[];
}
export interface WordEvidence {
    wordId: string;
    detectionId: string;
    tokenIndices: number[];
    geometry: 'ctc-estimate';
}
export interface ReviewBundle {
    schema: 'paddle-review-v1';
    documentFingerprint: string;
    raw: NeuralRasterEvidence;
    page: ReviewPage;
    wordEvidence: WordEvidence[];
    publication: 'BLOCKED_UNQUALIFIED';
}
export declare function assembleReviewPage(input: RasterPage, g: PageGeometry, evidence: NeuralRasterEvidence): ReviewBundle;
