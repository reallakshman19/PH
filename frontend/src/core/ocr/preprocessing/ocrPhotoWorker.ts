import { analyzeOcrPhoto } from './ocrPhotoRaster';

self.onmessage = async (event: MessageEvent<Blob>) => {
  try { self.postMessage(await analyzeOcrPhoto(event.data)); } catch { self.postMessage(null); }
};
