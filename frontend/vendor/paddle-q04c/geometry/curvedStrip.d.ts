import type { DbColumnEvidence } from '../detection/dbPostProcess';
import { type RgbaImage } from './cropSampler';
import type { Point } from './homography';
/** Diagnostic-only policy. Horizontal text strips; no semantics inferred from component IDs. */
export interface StripPolicy {
    minAspect: number;
    maxThicknessRatio: number;
    maxCenterStep: number;
    paddingRatio: number;
    maxEndPadding: number;
    maxColumns: number;
    maxPairChecks: number;
}
export interface StripPlan {
    readonly id: string;
    readonly mapWidth: number;
    readonly mapHeight: number;
    readonly left: number;
    readonly top: readonly number[];
    readonly bottom: readonly number[];
    readonly mapping: 'piecewise-linear-strip-v1';
}
export interface StripDecision {
    id: string;
    plan?: StripPlan;
    reason?: 'not-horizontal-line' | 'irregular-band' | 'neighbor-conflict';
}
export interface StripCrop extends RgbaImage {
    readonly plan: StripPlan;
    readonly rasterWidth: number;
    readonly rasterHeight: number;
}
/** A strip is proposed only where the complete threshold component fits inside a
 * non-overlapping corridor. Adjacent accepted components impose midpoint fences.
 * This is not a glyph boundary, an upstream unclip, or a production line classifier.
 * All knots are in original detector coordinates; no destructive page warp. */
export declare function planCurvedStrips(items: readonly DbColumnEvidence[], w: number, h: number, p: StripPolicy, signal?: AbortSignal): StripDecision[];
export declare function stripToRaster(c: Pick<StripCrop, 'plan' | 'width' | 'height' | 'rasterWidth' | 'rasterHeight'>, point: Point): Point;
export declare function rasterToStrip(c: Pick<StripCrop, 'plan' | 'width' | 'height' | 'rasterWidth' | 'rasterHeight'>, point: Point): Point;
/** Aspect from median strip thickness, not the enclosing rigid rectangle. */
export declare function stripDimensions(p: StripPlan, rasterWidth: number, rasterHeight: number, height: number, minWidth: number, maxWidth: number): {
    width: number;
    height: number;
};
/** Diagnostic crop only. The nonlinear mapping cannot be represented by RectifiedCrop.cropToRaster. */
export declare function rectifyStrip(image: RgbaImage, p: StripPlan, width: number, height: number, maxPixels: number, signal?: AbortSignal): StripCrop;
/** Exact piecewise-linear corridor boundary, including every interior knot. */
export declare function stripPolygon(c: Pick<StripCrop, 'plan' | 'width' | 'height' | 'rasterWidth' | 'rasterHeight'>, a: number, b: number): Point[];
