import { type IlluminationPolicy } from '../enhancement/illumination';
import type { RasterPage, RasterPipelineModules, Detection } from '../contracts/pipelineTypes';
import { type PipelineLimits } from './pipelineController';
import { type DetectorConfig } from '../detection/dbDetector';
import { type RecognizerConfig, type RecognizedLine } from '../recognition/textRecognizer';
import type { OnnxSessionManager } from '../runtime/onnxSessionManager';
/** Raw raster evidence only: not an OcrPageResult or an export-ready page. */
export interface NeuralRasterEvidence {
    documentFingerprint: string;
    pageIndex: number;
    rasterWidth: number;
    rasterHeight: number;
    pixelToPdf: RasterPage['pixelToPdf'];
    detections: readonly Detection[];
    lines: readonly RecognizedLine[];
    status: 'recognized' | 'partial' | 'no-text-detected';
}
export interface NeuralPipelineConfig {
    detector: DetectorConfig;
    recognizer: RecognizerConfig;
    limits: PipelineLimits;
    illumination?: IlluminationPolicy;
    /** Explicit source-owned single word crop: use its supplied geometry, not detector geometry. */
    selectedWordCrop?: boolean;
}
export type RasterDecoder = RasterPipelineModules<NeuralRasterEvidence>['decode'];
/** Browser worker image decoder. The caller must enforce encoded size before decode; dimensions checked again after decode. */
export declare const decodeRasterImage: RasterDecoder;
/** Validate raw evidence at both worker and host boundaries; not a canonical PDF validator. */
export declare function validateNeuralEvidence(result: NeuralRasterEvidence, page: RasterPage): void;
export declare function runNeuralRasterPage(input: RasterPage, runtime: OnnxSessionManager, config: NeuralPipelineConfig, signal?: AbortSignal, decode?: RasterDecoder): Promise<NeuralRasterEvidence>;
