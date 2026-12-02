import { isOperationCancelledError, raceWithAbort, throwIfAborted } from '@/core/cancellation/operationCancellation';
import type { OcrEnginePageInput } from '../engines/ocrEngineContract';
import { deskewOcrPage } from './ocrDeskew';

export async function prepareOcrDeskew(
  page: OcrEnginePageInput,
  signal?: AbortSignal,
): Promise<OcrEnginePageInput> {
  throwIfAborted(signal, 'prepare scan orientation');
  if (!page.pixelToPdfTransform || page.region) return page;
  if (typeof window === 'undefined') return deskewOcrPage(page, signal);
  if (typeof Worker === 'undefined') return page;

  let worker: Worker | undefined;
  try {
    const activeWorker = new Worker(new URL('./ocrDeskewWorker.ts', import.meta.url), { type: 'module' });
    worker = activeWorker;
    const prepared = new Promise<OcrEnginePageInput | null>((resolve, reject) => {
      activeWorker.onmessage = (event: MessageEvent<OcrEnginePageInput | null>) => resolve(event.data);
      activeWorker.onerror = (event) => {
        event.preventDefault();
        reject(new Error(event.message));
      };
      const imageBytes = page.imageBytes.slice();
      activeWorker.postMessage({ ...page, imageBytes }, [imageBytes.buffer]);
    });
    return (await raceWithAbort(prepared, signal, 'prepare scan orientation')) ?? page;
  } catch (error) {
    if (isOperationCancelledError(error)) throw error;
    throwIfAborted(signal, 'prepare scan orientation');
    return page;
  } finally {
    worker?.terminate();
  }
}
