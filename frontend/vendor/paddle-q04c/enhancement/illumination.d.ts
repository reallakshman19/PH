import type { RasterFrame, StageContext } from '../contracts/pipelineTypes';
export interface IlluminationPolicy {
    tileSize: number;
    maxGain: number;
    strength: number;
}
/** Geometry-preserving background normalization. Upper luminance quantile rejects dark ink. */
export declare function normalizeIllumination(frame: RasterFrame, p: IlluminationPolicy, ctx: StageContext): RasterFrame;
