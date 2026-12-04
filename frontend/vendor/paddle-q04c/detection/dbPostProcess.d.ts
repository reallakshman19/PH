import type { Detection } from '../contracts/pipelineTypes';
import type { Point, Quad } from '../geometry/homography';
export interface DbPolicy {
    threshold: number;
    boxThreshold: number;
    unclipRatio: number;
    minSide: number;
    maxPixels: number;
    maxComponents: number;
    maxHullVertices: number;
    maxBoundaryPoints: number;
    maxDetections: number;
}
export interface ProbabilityMap {
    width: number;
    height: number;
    data: Float32Array;
}
/** Diagnostic source-mask envelope, in detector pixel-edge coordinates. */
export interface DbColumnEvidence {
    readonly id: string;
    readonly left: number;
    readonly top: readonly number[];
    readonly bottom: readonly number[];
}
export type DbAcceptedObserver = (evidence: DbColumnEvidence) => void;
export declare function convexHull(points: readonly Point[]): Point[];
/** Minimum-area rectangle by exhaustive edge orientations; bounded hull (not claimed upstream DB parity). */
export declare function minimumRect(hull: readonly Point[], maxVertices: number): {
    quad: Quad;
    width: number;
    height: number;
};
/** Stable long-axis crop order, left-to-right for near-horizontal and top-to-bottom for vertical. */
export declare function orderTextQuad(q: Quad): Quad;
export declare function decodeDbMap(map: ProbabilityMap, p: DbPolicy, signal?: AbortSignal, observe?: DbAcceptedObserver): Detection[];
/** Only use across passes whose coordinate provenance has already been unified. */
export declare function mergeDetections(items: readonly Detection[], iou: number, containment: number, maxCandidates: number): Detection[];
