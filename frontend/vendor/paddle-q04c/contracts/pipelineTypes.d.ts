import type { Affine, Quad } from '../geometry/homography';
/** All raster frames must be upright RGBA with explicit transform into source PDF space. */
export interface RasterFrame {
    readonly width: number;
    readonly height: number;
    readonly rgba: Uint8ClampedArray;
    readonly pixelToPdf: Affine;
}
export interface RasterPage {
    readonly documentFingerprint: string;
    readonly pageIndex: number;
    readonly imageBytes: Uint8Array;
    readonly rasterWidth: number;
    readonly rasterHeight: number;
    readonly pixelToPdf: Affine;
}
export interface Detection {
    readonly id: string;
    readonly quad: Quad;
    readonly score: number;
    readonly stripPlan?: import('../geometry/curvedStrip').StripPlan;
}
export interface RawLine {
    readonly detectionId: string;
    readonly text: string;
    readonly score: number;
    readonly rasterQuad: Quad;
}
export interface StageContext {
    readonly signal: AbortSignal;
    checkpoint(): void;
    defer(release: () => void | Promise<void>): void;
}
export interface RasterPipelineModules<Result> {
    decode(input: RasterPage, ctx: StageContext): Promise<RasterFrame>;
    prepare(frame: RasterFrame, ctx: StageContext): Promise<RasterFrame>;
    detect(frame: RasterFrame, ctx: StageContext): Promise<readonly Detection[]>;
    recognize(frame: RasterFrame, detections: readonly Detection[], ctx: StageContext): Promise<readonly RawLine[]>;
    assemble(page: RasterPage, frame: RasterFrame, detections: readonly Detection[], raw: readonly RawLine[], ctx: StageContext): Promise<Result>;
    validate(result: Result, page: RasterPage): void;
}
