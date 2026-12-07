import { OperationCancelledError, throwIfAborted } from '@/core/cancellation/operationCancellation';

type Dispatch = { start: () => void; cancel: () => void };
/** Shared cooperative admission for expensive worker calls, not a runtime
 * operation gate. FIFO jobs receive a slot even during continuous interaction.
 * It never preempts an in-flight native engine call or owns document state. */
export class WorkflowWorkerScheduler {
  private readonly queue: Dispatch[] = [];
  private running = 0;
  private interactive = false;
  private quietTimer?: ReturnType<typeof setTimeout>;
  private listening = false;
  private readonly input = () => {
    this.interactive = true;
    if (this.quietTimer !== undefined) clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => {
      this.quietTimer = undefined;
      this.interactive = false;
      this.pump();
    }, 180);
  };

  private readonly capacity: () => number;
  constructor(capacity = () => {
    const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
    // Reserve CPU capacity for PDF.js, the UI, and other existing services.
    return Math.max(1, Math.min(4, Math.floor(cores / 2)));
  }) { this.capacity = capacity; }

  run<T>(operation: string, signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
    try { throwIfAborted(signal, operation); } catch (error) { return Promise.reject(error); }
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        const index = this.queue.indexOf(entry);
        if (index < 0) return; // Running work owns its own cancellation/cleanup.
        this.queue.splice(index, 1);
        entry.cancel();
        this.pump();
      };
      const entry: Dispatch = {
        cancel: () => {
          signal?.removeEventListener('abort', abort);
          reject(new OperationCancelledError(operation, signal?.reason));
        },
        start: () => {
          signal?.removeEventListener('abort', abort);
          this.running++;
          void Promise.resolve().then(() => {
            throwIfAborted(signal, operation);
            return task();
          }).then(resolve, reject).finally(() => {
            this.running--;
            this.pump();
          });
        },
      };
      this.queue.push(entry);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      this.observe();
      this.pump();
    });
  }

  private pump(): void {
    const capacity = Math.max(1, Math.floor(this.capacity()) || 1);
    const limit = this.interactive ? Math.max(1, capacity - 1) : capacity;
    while (this.running < limit && this.queue.length) this.queue.shift()!.start();
    if (!this.running && !this.queue.length) this.stopObserving();
  }

  private observe(): void {
    if (this.listening || typeof window === 'undefined') return;
    this.listening = true;
    for (const type of ['pointerdown', 'wheel', 'keydown', 'touchmove']) {
      window.addEventListener(type, this.input, { passive: true, capture: true });
    }
  }

  private stopObserving(): void {
    if (this.listening) {
      for (const type of ['pointerdown', 'wheel', 'keydown', 'touchmove']) {
        window.removeEventListener(type, this.input, true);
      }
      this.listening = false;
    }
    if (this.quietTimer !== undefined) clearTimeout(this.quietTimer);
    this.quietTimer = undefined;
    this.interactive = false;
  }
}

// No worker, event listener or polling timer is created at app startup.
export const workflowWorkerScheduler = new WorkflowWorkerScheduler();
