import type { OcrEnginePageInput } from '../engines/ocrEngineContract';
import { projectRectWithAffineTransform } from '../ocrViewportGeometry';
import { rgbaToGrayscale } from '../preprocessing/ocrImagePreprocessor';
import type { OcrAffineTransform, PdfRect } from '../types';
import { findOcrRuledTableRegions } from './ocrRuledTableEvidence';

async function readTableBounds(page: OcrEnginePageInput): Promise<PdfRect[]> {
  if (!page.pixelToPdfTransform) return [];
  const bitmap = await createImageBitmap(new Blob([page.imageBytes.slice().buffer]));
  try {
    const scale = Math.min(1, 900 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return [];
    context.imageSmoothingQuality = 'high';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const gray = rgbaToGrayscale(context.getImageData(0, 0, width, height).data, width, height);
    const [a, b, c, d, e, f] = page.pixelToPdfTransform;
    const scaleX = bitmap.width / width;
    const scaleY = bitmap.height / height;
    const transform: OcrAffineTransform = [a * scaleX, b * scaleX, c * scaleY, d * scaleY, e, f];
    return findOcrRuledTableRegions(gray, width, height)
      .map((region) => projectRectWithAffineTransform(region, transform));
  } finally {
    bitmap.close();
  }
}

declare const self: {
  onmessage: ((event: MessageEvent<OcrEnginePageInput>) => void) | null;
  postMessage: (bounds: PdfRect[]) => void;
};

self.onmessage = async ({ data }) => {
  try {
    self.postMessage(await readTableBounds(data));
  } catch {
    self.postMessage([]);
  }
};
