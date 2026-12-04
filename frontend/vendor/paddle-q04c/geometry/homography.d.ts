/** Pixel-space projective map. Coordinates represent continuous pixel edges. */
export type Point = readonly [number, number];
export type Quad = readonly [Point, Point, Point, Point];
export type Matrix3 = readonly [number, number, number, number, number, number, number, number, number];
export type Affine = readonly [number, number, number, number, number, number];
export type Rect = {
    x: number;
    y: number;
    width: number;
    height: number;
};
export declare function project(m: Matrix3, p: Point): Point;
export declare function multiply(a: Matrix3, b: Matrix3): Matrix3;
/** Ordered, convex quads; normalization improves numerical conditioning. */
export declare function homography(from: Quad, to: Quad): Matrix3;
export declare function applyAffine(m: Affine, p: Point): Point;
export declare function bounds(points: readonly Point[]): Rect;
/** No clipping: source PDF user space can contain nonzero/negative crop origins. */
export declare function cropRectToPdf(rect: Rect, cropToRaster: Matrix3, rasterToPdf: Affine): Rect;
