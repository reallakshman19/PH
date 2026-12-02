import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import type { DividedTableDraft, StructureKind, StructuredDraft } from './ocrStructuredDraft';

import type { TableDivider } from './ocrTableDivider';

export function readOcrStructuredDraft(bytes: Uint8Array, kind: StructureKind, signal: AbortSignal) {
  return runDraft<StructuredDraft>(bytes, kind, signal);
}

export function readOcrDividedTable(bytes: Uint8Array, divider: TableDivider, signal: AbortSignal) {
  return runDraft<DividedTableDraft>(bytes, 'table', signal, divider);
}

async function runDraft<T>(bytes: Uint8Array, kind: StructureKind, signal: AbortSignal, divider?: TableDivider): Promise<T | null> {
  signal.throwIfAborted();
  if (typeof Worker === 'undefined') return null;
  const scoped = AbortSignal.any([signal, AbortSignal.timeout(divider ? 90_000 : 70_000)]);
  const worker = new Worker(new URL('./ocrStructuredDraftWorker.ts', import.meta.url), { type: 'module' });
  try {
    const ready = new Promise<T | null>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<T | null>) => resolve(event.data);
      worker.onerror = event => { event.preventDefault(); reject(new Error('Structured OCR could not read this selection.')); };
      const owned = bytes.slice();
      worker.postMessage({ bytes: owned, kind, ...(divider ? { divider } : {}) }, [owned.buffer]);
    });
    return await raceWithAbort(ready, scoped, 'read structured OCR draft');
  } finally {
    worker.terminate();
  }
}
