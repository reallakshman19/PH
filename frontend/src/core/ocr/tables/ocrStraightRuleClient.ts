import { raceWithAbort } from '@/core/cancellation/operationCancellation';
import type { PdfRect } from '../types';
import type { StraightRuleResult } from './ocrStraightRuleWorker';

export async function readStraightTableRules(imageBytes: Uint8Array, bounds: PdfRect,
  signal: AbortSignal, wholePage=false): Promise<StraightRuleResult | null> {
  signal.throwIfAborted();
  if (!imageBytes.length || typeof Worker === 'undefined') return null;
  const worker = new Worker(new URL('./ocrStraightRuleWorker.ts', import.meta.url), { type: 'module' });
  try {
    const result = new Promise<StraightRuleResult | null>(resolve => {
      worker.onmessage = ({ data }: MessageEvent<StraightRuleResult | null>) => resolve(data);
      worker.onerror = event => { event.preventDefault(); resolve(null); };
      const bytes = imageBytes.slice();
      worker.postMessage({ bytes, bounds,wholePage }, [bytes.buffer]);
    });
    return await raceWithAbort(result, AbortSignal.any([signal, AbortSignal.timeout(4000)]), 'read straight table rules');
  } finally {
    worker.terminate();
  }
}
