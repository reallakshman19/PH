import { homography, multiply, project } from './homography';
export function assertImage(image) { if (!Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height) || image.width <= 0 || image.height <= 0 || !(image.rgba instanceof Uint8ClampedArray) || image.rgba.length !== image.width * image.height * 4)
    throw Error('IMAGE_INVALID'); }
/** Pixel-edge coordinates, pixel centres at i+0.5. Bilinear, edge replicated. Alpha composites over white. */
export function sampleRgb(image, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y))
        throw Error('SAMPLE_NONFINITE');
    x = Math.max(0, Math.min(image.width - 1, x - .5));
    y = Math.max(0, Math.min(image.height - 1, y - .5));
    const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(x0 + 1, image.width - 1), y1 = Math.min(y0 + 1, image.height - 1), dx = x - x0, dy = y - y0;
    const channel = (px, py, c) => { const i = (py * image.width + px) * 4 + c; const a = image.rgba[i + 3 - c] / 255; return image.rgba[i] * a + 255 * (1 - a); };
    return [0, 1, 2].map(c => ((1 - dx) * channel(x0, y0, c) + dx * channel(x1, y0, c)) * (1 - dy) + ((1 - dx) * channel(x0, y1, c) + dx * channel(x1, y1, c)) * dy);
}
export function rectQuad(width, height) { return [[0, 0], [width, 0], [width, height], [0, height]]; }
export function rectifyCrop(image, quad, width, height, maxPixels, signal) {
    assertImage(image);
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 || !Number.isSafeInteger(maxPixels) || width * height > maxPixels)
        throw Error('CROP_BUDGET_EXCEEDED');
    if (quad.some(([x, y]) => x < 0 || x > image.width || y < 0 || y > image.height))
        throw Error('CROP_OUTSIDE_RASTER');
    const cropToRaster = homography(rectQuad(width, height), quad), rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        signal?.throwIfAborted();
        for (let x = 0; x < width; x++) {
            const [sx, sy] = project(cropToRaster, [x + .5, y + .5]);
            const rgb = sampleRgb(image, sx, sy), i = (y * width + x) * 4;
            rgba.set(rgb, i);
            rgba[i + 3] = 255;
        }
    }
    return { width, height, rgba, cropToRaster };
}
export function rotateCrop180(crop) {
    assertImage(crop);
    const rgba = new Uint8ClampedArray(crop.rgba.length);
    for (let i = 0; i < rgba.length; i += 4)
        rgba.set(crop.rgba.subarray(rgba.length - i - 4, rgba.length - i), i);
    return { ...crop, rgba, cropToRaster: multiply(crop.cropToRaster, [-1, 0, crop.width, 0, -1, crop.height, 0, 0, 1]) };
}
