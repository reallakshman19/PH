import type { RasterPage } from '../contracts/pipelineTypes';
import type { Affine, Rect } from '../geometry/homography';
import type { NeuralRasterEvidence } from '../pipeline/neuralRasterPipeline';
import { type ReviewBundle, type ReviewPage, type ReviewDiagnostic } from '../results/resultAssembler';
/** Structural input subset compatible with the existing OcrEnginePageInput; caller owns native/blank preflight. */
export interface ReviewInputPage {
    pageIndex: number;
    imageBytes: Uint8Array;
    width: number;
    height: number;
    rasterWidth?: number;
    rasterHeight?: number;
    pixelToPdfTransform?: Affine;
    viewportTransform?: Affine;
    region?: Rect;
    fullViewport?: {
        width: number;
        height: number;
    };
}
export interface ReviewInput {
    documentFingerprint: string;
    pages: ReviewInputPage[];
    profile: {
        id: string;
    };
    abortSignal?: AbortSignal;
}
export interface ReviewDocument {
    documentFingerprint: string;
    createdAt: string;
    engineId: 'paddle-ocr';
    profileId: string;
    pages: ReviewPage[];
    diagnostics: ReviewDiagnostic[];
}
export interface ReviewWorker {
    recognize(page: RasterPage, timeoutMs: number, signal?: AbortSignal): Promise<NeuralRasterEvidence>;
    close(): void;
}
export interface ReviewDocumentBundle {
    result: ReviewDocument;
    evidence: ReviewBundle[];
    publication: 'BLOCKED_UNQUALIFIED';
}
/** Review-only vertical seam. Never install in default registry or publish to project state. No native passthrough or mixed merge here. */
export declare function recognizeForReview(input: ReviewInput, createWorker: () => ReviewWorker, timeoutMs: number): Promise<ReviewDocumentBundle>;
