import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import { compareNumericReads, type NumericReview } from './numericRead';

type WorkerResult = { review: NumericReview } | { failure: string } | { baseline: string };

export async function readNumericCrop(bytes: Uint8Array, signal: AbortSignal): Promise<NumericReview> {
  signal.throwIfAborted();
  if (bytes.byteLength < 1 || bytes.byteLength > 4_000_000) {
    throw new Error('Select only one short value and its unit.');
  }
  const scoped = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
  const worker = new Worker(new URL('./numericReadWorker.ts', import.meta.url), { type: 'module' });
  let localBaseline: string | undefined;
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const pending = new Promise<NumericReview>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<WorkerResult>) => {
        if ('baseline' in event.data) {
          const { baseline } = event.data;
          localBaseline = baseline;
          if (fallbackTimer === undefined) {
            fallbackTimer = setTimeout(() => resolve(compareNumericReads(baseline, null, null)), 8_000);
          }
        } else if ('review' in event.data) resolve(event.data.review);
        else reject(new Error(event.data.failure));
      };
      worker.onerror = (event) => {
        event.preventDefault();
        if (localBaseline !== undefined) resolve(compareNumericReads(localBaseline, null, null));
        else reject(new Error('Check number could not start. Try an updated browser or reload the preview.'));
      };
      const owned = bytes.slice();
      worker.postMessage(owned, [owned.buffer]);
    });
    return await raceWithAbort(pending, scoped, 'check OCR number');
  } catch (error) {
    if (!signal.aborted && scoped.aborted && localBaseline !== undefined) {
      return compareNumericReads(localBaseline, null, null);
    }
    throw error;
  } finally {
    clearTimeout(fallbackTimer);
    worker.terminate();
  }
}
