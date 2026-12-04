import { assertImage, sampleRgb } from '../geometry/cropSampler';
/** Explicit resize into top-left content, pad in normalized space; no guessed model constants. */
export function prepareImageTensor(image, width, height, contentWidth, contentHeight, spec, signal) {
    assertImage(image);
    const sizes = [width, height, contentWidth, contentHeight, spec.maxElements];
    if (sizes.some(n => !Number.isSafeInteger(n) || n <= 0) || contentWidth > width || contentHeight > height || width * height * 3 > spec.maxElements)
        throw Error('IMAGE_TENSOR_BUDGET');
    if (!spec.name || !['RGB', 'BGR'].includes(spec.channelOrder) || !Number.isFinite(spec.scale) || spec.scale <= 0 || [spec.mean, spec.std, spec.pad].some(a => a.length !== 3 || !a.every(Number.isFinite)) || spec.std.some(n => n <= 0))
        throw Error('IMAGE_TENSOR_SPEC_INVALID');
    const plane = width * height, data = new Float32Array(3 * plane);
    for (let c = 0; c < 3; c++)
        data.fill(spec.pad[c], c * plane, (c + 1) * plane);
    for (let y = 0; y < contentHeight; y++) {
        signal?.throwIfAborted();
        for (let x = 0; x < contentWidth; x++) {
            const rgb = sampleRgb(image, (x + .5) * image.width / contentWidth, (y + .5) * image.height / contentHeight);
            for (let c = 0; c < 3; c++) {
                const value = (rgb[spec.channelOrder === 'RGB' ? c : 2 - c] * spec.scale - spec.mean[c]) / spec.std[c];
                data[c * plane + y * width + x] = value;
            }
        }
    }
    if (!data.every(Number.isFinite))
        throw Error('IMAGE_TENSOR_NONFINITE');
    return { name: spec.name, dims: [1, 3, height, width], data };
}
