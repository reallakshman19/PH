interface SampleTap {
  index: number;
  weight: number;
}

function triangleTaps(sourceLength: number, targetLength: number): SampleTap[][] {
  const scale = sourceLength / targetLength;
  return Array.from({ length: targetLength }, (_, index) => {
    const center = (index + 0.5) * scale;
    const taps: SampleTap[] = [];
    const first = Math.max(0, Math.floor(center - scale));
    const last = Math.min(sourceLength, Math.ceil(center + scale));
    let total = 0;
    for (let source = first; source < last; source++) {
      const weight = Math.max(0, 1 - Math.abs(source + 0.5 - center) / scale);
      if (weight > 0) {
        taps.push({ index: source, weight });
        total += weight;
      }
    }
    for (const tap of taps) tap.weight /= total;
    return taps;
  });
}

/**
 * Preserve thin scan rules during reduction. Widen the triangle kernel in
 * source coordinates in proportion to the reduction along each axis.
 */
export function sampleVerifiedTableGray(
  source: Uint8Array,
  sourceWidth: number,
  sourceHeight: number,
  width: number,
  height: number,
): Uint8Array {
  if (sourceWidth === width && sourceHeight === height) return source;
  const xTaps = triangleTaps(sourceWidth, width);
  const yTaps = triangleTaps(sourceHeight, height);
  const horizontal = new Float32Array(width * sourceHeight);
  for (let y = 0; y < sourceHeight; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (const tap of xTaps[x]) sum += source[y * sourceWidth + tap.index] * tap.weight;
      horizontal[y * width + x] = sum;
    }
  }
  const result = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (const tap of yTaps[y]) sum += horizontal[tap.index * width + x] * tap.weight;
      result[y * width + x] = Math.round(sum);
    }
  }
  return result;
}
