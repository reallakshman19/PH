import { isOperationCancelledError, raceWithAbort, throwIfAborted } from '@/core/cancellation/operationCancellation';
import { analyzeOcrPhoto, type PreparedOcrPhoto } from './ocrPhotoRaster';

export async function prepareOcrPhoto(image: Blob, signal?: AbortSignal): Promise<PreparedOcrPhoto | null> {
  throwIfAborted(signal, 'prepare photographed page');
  if (typeof window === 'undefined') return raceWithAbort(analyzeOcrPhoto(image), signal, 'prepare photographed page');
  if (typeof Worker === 'undefined') return null;
  let worker: Worker | undefined;
  try {
    const active = new Worker(new URL('./ocrPhotoWorker.ts', import.meta.url), { type: 'module' });
    worker = active;
    const response = new Promise<PreparedOcrPhoto | null>((resolve, reject) => {
      active.onmessage = (event: MessageEvent<PreparedOcrPhoto | null>) => resolve(event.data);
      active.onerror = (event) => { event.preventDefault(); reject(new Error(event.message)); };
      active.postMessage(image);
    });
    return await raceWithAbort(response, signal, 'prepare photographed page');
  } catch (error) {
    if (isOperationCancelledError(error)) throw error;
    return null;
  } finally {
    worker?.terminate();
  }
}
