import { rgbaToGrayscale } from './ocrImagePreprocessor';
import { estimatePhotoMesh, photoInterpolation, planPhotoRegions, type PhotoMesh, type PhotoRegion } from './ocrPhotoLayout';

export interface PreparedOcrPhoto {
  original: PhotoRegion[];
  rectified?: { image: Blob; mesh: PhotoMesh };
}
const ANALYSIS_SIDE = 850;
const MAX_WARP_PIXELS = 8_000_000;

export async function analyzeOcrPhoto(image: Blob): Promise<PreparedOcrPhoto | null> {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return null;
  const bitmap = await createImageBitmap(image);
  try {
    const w = bitmap.width, h = bitmap.height;
    const scale = Math.min(1, ANALYSIS_SIDE / Math.max(w, h));
    const nx = Math.round(w * scale), ny = Math.round(h * scale);
    if (nx < 100 || ny < 100 || w * h > MAX_WARP_PIXELS) return null;
    const sample = new OffscreenCanvas(nx, ny).getContext('2d', { willReadFrequently: true });
    if (!sample) return null;
    sample.fillStyle = '#fff'; sample.fillRect(0, 0, nx, ny);
    sample.drawImage(bitmap, 0, 0, nx, ny);
    const gray = rgbaToGrayscale(sample.getImageData(0, 0, nx, ny).data, nx, ny);
    const scaleRect = (r: PhotoRegion): PhotoRegion => {
      const left = Math.round(r.left * w / nx), top = Math.round(r.top * h / ny);
      return { ...r, left, top, width: Math.round((r.left + r.width) * w / nx) - left,
        height: Math.round((r.top + r.height) * h / ny) - top };
    };
    const original = planPhotoRegions(gray, nx, ny).map(scaleRect);
    const mesh = estimatePhotoMesh(gray, nx, ny);
    // Separately recognized table columns are usually stronger evidence than
    // local slopes, which can reflect borders or alternating cell content.
    if (!mesh || original.some(region => region.group)) return { original };
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { original };
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(bitmap, 0, 0);
    const from = ctx.getImageData(0, 0, w, h).data, dest = ctx.createImageData(w, h);
    const columns = Array.from({ length: w }, (_, i) => photoInterpolation(mesh.x, i * nx / w));
    for (let y = 0; y < h; y++) {
      const [j, b] = photoInterpolation(mesh.y, y * ny / h);
      for (let x = 0; x < w; x++) {
        const [i, a] = columns[x], k = j * mesh.x.length + i, m = k + mesh.x.length;
        const offset = ((mesh.offsets[k] * (1 - a) + mesh.offsets[k + 1] * a) * (1 - b)
          + (mesh.offsets[m] * (1 - a) + mesh.offsets[m + 1] * a) * b) * h / ny;
        const sy = Math.max(0, Math.min(h - 1, y + offset)), lo = Math.floor(sy);
        const hi = Math.min(h - 1, lo + 1), t = sy - lo;
        const aIndex = (lo * w + x) * 4, bIndex = (hi * w + x) * 4, out = (y * w + x) * 4;
        for (let channel = 0; channel < 3; channel++) dest.data[out + channel]
          = from[aIndex + channel] * (1 - t) + from[bIndex + channel] * t;
        dest.data[out + 3] = 255;
      }
    }
    ctx.putImageData(dest, 0, 0);
    return { original, rectified: { image: await canvas.convertToBlob({ type: 'image/png' }), mesh } };
  } finally {
    bitmap.close();
  }
}
