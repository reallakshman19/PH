import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import type { StructureKind, StructuredDraft } from './ocrStructuredDraft';

export async function readOcrStructuredDraft(bytes: Uint8Array, kind: StructureKind, signal: AbortSignal): Promise<StructuredDraft | null> {
  signal.throwIfAborted();
  if (typeof Worker === 'undefined') return null;
  const scoped = AbortSignal.any([signal, AbortSignal.timeout(70_000)]);
  const worker = new Worker(new URL('./ocrStructuredDraftWorker.ts', import.meta.url), { type: 'module' });
  try {
    const ready = new Promise<StructuredDraft | null>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<StructuredDraft | null>) => resolve(event.data);
      worker.onerror = event => { event.preventDefault(); reject(new Error('Structured OCR could not read this selection.')); };
      const owned = bytes.slice();
      worker.postMessage({ bytes: owned, kind }, [owned.buffer]);
    });
    return await raceWithAbort(ready, scoped, 'read structured OCR draft');
  } finally {
    worker.terminate();
  }
}
