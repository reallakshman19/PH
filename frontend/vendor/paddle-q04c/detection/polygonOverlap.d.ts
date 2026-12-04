import { type Quad } from '../geometry/homography';
/** Convex quadrilateral clipping: no AABB-only deduplication. */
export declare function quadOverlap(a: Quad, b: Quad): {
    intersection: number;
    iou: number;
    containment: number;
};
