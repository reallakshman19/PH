import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import type { OcrEnginePageInput } from '../engines/ocrEngineContract';
import type { VerifiedTableDraft, VerifiedTableOptions, VerifiedTableWorkerMessage } from './verifiedTableTypes';

export type { VerifiedTableCell, VerifiedTableDraft, VerifiedTableOptions } from './verifiedTableTypes';

export async function readVerifiedTable(
  pageInput: OcrEnginePageInput,
  signal: AbortSignal,
  options?: VerifiedTableOptions,
): Promise<VerifiedTableDraft | null> {
  signal.throwIfAborted();
  if (typeof Worker === 'undefined') throw new Error('This browser cannot run table OCR in a worker.');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
  const worker = new Worker(new URL('./verifiedTableWorker.ts', import.meta.url), { type: 'module' });
  try {
    const result = new Promise<VerifiedTableDraft | null>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<VerifiedTableWorkerMessage>) => {
        if (data.kind === 'error') reject(new Error(data.message));
        else resolve(data.draft);
      };
      worker.onerror = event => {
        event.preventDefault();
        reject(new Error('The table OCR worker could not read this selection.'));
      };
      const bytes = pageInput.imageBytes.slice();
      worker.postMessage({
        bytes, comparePaddle: options?.comparePaddle === true, cellPreprocessing: options?.cellPreprocessing,
        languageHints: options?.languageHints, reread: options?.reread,
      }, [bytes.buffer]);
    });
    return await raceWithAbort(result, deadline, 'read verified table');
  } finally {
    worker.terminate();
  }
}
