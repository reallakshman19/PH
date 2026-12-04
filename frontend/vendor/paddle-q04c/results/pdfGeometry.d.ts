import { type Affine, type Quad, type Rect } from '../geometry/homography';
import type { RasterPage } from '../contracts/pipelineTypes';
/** Dimensions are the full scale-one viewport, not the unrotated MediaBox. */
export interface PageGeometry {
    width: number;
    height: number;
    viewportTransform: Affine;
    region?: Rect;
}
export declare function rectCorners(r: Rect): Quad;
export declare function exactAffine(a: Affine): void;
export declare function displayRect(g: PageGeometry, r: Rect): Rect;
export declare function rasterPdfQuad(p: RasterPage, q: Quad): Quad;
/** PDF.js orthogonal viewport only; raster edges must cover the declared full page or ROI. */
export declare function validatePageGeometry(p: RasterPage, g: PageGeometry): void;
export declare function validatePdfBox(g: PageGeometry, r: Rect): void;
export declare function quadContains(outer: Quad, inner: Quad): boolean;
