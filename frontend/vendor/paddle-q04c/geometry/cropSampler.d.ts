import { type Matrix3, type Quad } from './homography';
export interface RgbaImage {
    readonly width: number;
    readonly height: number;
    readonly rgba: Uint8ClampedArray;
}
export interface RectifiedCrop extends RgbaImage {
    readonly cropToRaster: Matrix3;
}
export declare function assertImage(image: RgbaImage): void;
/** Pixel-edge coordinates, pixel centres at i+0.5. Bilinear, edge replicated. Alpha composites over white. */
export declare function sampleRgb(image: RgbaImage, x: number, y: number): readonly [number, number, number];
export declare function rectQuad(width: number, height: number): Quad;
export declare function rectifyCrop(image: RgbaImage, quad: Quad, width: number, height: number, maxPixels: number, signal?: AbortSignal): RectifiedCrop;
export declare function rotateCrop180(crop: RectifiedCrop): RectifiedCrop;
