import type { RasterFrame, Detection, StageContext, RawLine } from '../contracts/pipelineTypes';
import { type RectifiedCrop } from '../geometry/cropSampler';
import { type Point, type Quad } from '../geometry/homography';
import type { OnnxSessionManager } from '../runtime/onnxSessionManager';
import { type ImageTensorSpec } from '../runtime/tensorPreparation';
import { type CtcContract, type CtcEmission } from './ctcDecoder';
export interface RecognizerConfig {
    modelId: string;
    image: ImageTensorSpec;
    height: number;
    minWidth: number;
    maxWidth: number;
    ctc: CtcContract;
    maxCropPixels: number;
    orientation?: {
        modelId: string;
        image: ImageTensorSpec;
        width: number;
        height: number;
        flipIndex: 0 | 1;
        threshold: number;
        domain: 'probabilities' | 'logits';
    };
}
export interface AlignedToken {
    text: string;
    score: number;
    rasterQuad: Quad;
    startFrame: number;
    endFrameExclusive: number;
    geometry: 'ctc-estimate';
    rasterPolygon?: readonly Point[];
    stripReversed?: boolean;
}
export interface RecognizedLine extends RawLine {
    readonly tokens: readonly AlignedToken[];
    readonly rasterPolygon?: readonly Point[];
    readonly recognitionStatus: 'recognized' | 'empty';
}
export declare function alignTokens(emissions: readonly CtcEmission[], frames: number, crop: RectifiedCrop): AlignedToken[];
/** Unpadded dynamic-width inference only: no guessed frame mask, no truncation. */
export declare function recognizeText(runtime: OnnxSessionManager, frame: RasterFrame, detections: readonly Detection[], c: RecognizerConfig, ctx: StageContext): Promise<RecognizedLine[]>;
