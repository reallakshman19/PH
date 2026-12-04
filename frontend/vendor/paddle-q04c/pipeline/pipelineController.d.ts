import type { RasterPage, RasterPipelineModules } from '../contracts/pipelineTypes';
export declare class PipelineError extends Error {
    readonly stage: string;
    readonly code: string;
    constructor(stage: string, code: string, cause?: unknown);
}
export interface PipelineLimits {
    maxPixels: number;
    maxEncodedBytes: number;
    maxDetections: number;
    timeoutMs: number;
}
/** Cooperative timeout: worker owner must terminate an unresponsive worker. No unsafe Promise.race cleanup. */
export declare function runRasterPipeline<Result>(input: RasterPage, modules: RasterPipelineModules<Result>, limits: PipelineLimits, external?: AbortSignal): Promise<Result>;
