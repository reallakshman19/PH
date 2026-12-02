import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import type { NumericReview } from './numericRead';

type WorkerResult = { review: NumericReview } | { failure: string };

export async function readNumericCrop(bytes: Uint8Array, signal: AbortSignal): Promise<NumericReview> {
  signal.throwIfAborted();
  if (bytes.byteLength < 1 || bytes.byteLength > 4_000_000) {
    throw new Error('Select only one short value and its unit.');
  }
  const scoped = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
  const worker = new Worker(new URL('./numericReadWorker.ts', import.meta.url), { type: 'module' });
  try {
    const pending = new Promise<NumericReview>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<WorkerResult>) => {
        if ('review' in event.data) resolve(event.data.review);
        else reject(new Error(event.data.failure));
      };
      worker.onerror = (event) => {
        event.preventDefault();
        reject(new Error('Check number could not start. Try an updated browser or reload the preview.'));
      };
      const owned = bytes.slice();
      worker.postMessage(owned, [owned.buffer]);
    });
    return await raceWithAbort(pending, scoped, 'check OCR number');
  } finally {
    worker.terminate();
  }
}
