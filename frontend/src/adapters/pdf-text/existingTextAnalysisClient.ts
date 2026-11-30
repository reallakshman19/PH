import {
  OperationCancelledError,
  raceWithAbort,
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import {
  evaluateExistingTextUiCapability,
  type ExistingTextUiCapability,
  type ExistingTextUiEvaluationInput,
} from './PdfLibExistingTextUiEvaluation';
import type {
  ExistingTextAnalysisRequest,
  ExistingTextAnalysisResponse,
} from './existingTextAnalysisWorker';

interface PendingCheck {
  resolve: (result: ExistingTextUiCapability) => void;
  reject: (error: Error) => void;
}

interface AnalysisSession {
  worker: Worker;
  pdfBytes: Uint8Array;
  revisionId: string;
  pending: Map<number, PendingCheck>;
  sequence: number;
  idleTimer?: ReturnType<typeof setTimeout>;
}

const OPERATION = 'check existing PDF text';
const IDLE_WORKER_MS = 30_000;
let currentSession: AnalysisSession | undefined;
const unavailableWorkerRevisions = new WeakMap<Uint8Array, string>();

class AnalysisWorkerTransportError extends Error {}

function closeSession(session: AnalysisSession, reason?: Error): void {
  clearTimeout(session.idleTimer);
  session.worker.terminate();
  if (reason) {
    for (const check of session.pending.values()) check.reject(reason);
  }
  session.pending.clear();
  if (currentSession === session) currentSession = undefined;
}

function scheduleIdleClose(session: AnalysisSession): void {
  if (currentSession !== session || session.pending.size !== 0) return;
  clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => closeSession(session), IDLE_WORKER_MS);
}

function openSession(pdfBytes: Uint8Array, revisionId: string): AnalysisSession {
  let worker: Worker;
  try {
    worker = new Worker(new URL('./existingTextAnalysisWorker.ts', import.meta.url), { type: 'module' });
  } catch (error) {
    throw new AnalysisWorkerTransportError('Could not start the PDF text worker.', { cause: error });
  }
  const session: AnalysisSession = { worker, pdfBytes, revisionId, pending: new Map(), sequence: 0 };
  worker.onmessage = (event: MessageEvent<ExistingTextAnalysisResponse>) => {
    const response = event.data;
    const check = session.pending.get(response.id);
    if (!check) return;
    session.pending.delete(response.id);
    if ('error' in response) check.reject(new Error(response.error));
    else check.resolve(response.capability);
    scheduleIdleClose(session);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    closeSession(session, new AnalysisWorkerTransportError(event.message || 'Could not load the PDF text worker.'));
  };
  worker.onmessageerror = () => closeSession(session, new AnalysisWorkerTransportError('Could not read the PDF text worker response.'));
  return session;
}

export async function checkExistingTextCapability(
  input: ExistingTextUiEvaluationInput,
): Promise<ExistingTextUiCapability> {
  const { pdfBytes, signal, currentRevisionId } = input;
  throwIfAborted(signal, OPERATION);
  if (typeof Worker !== 'undefined' && unavailableWorkerRevisions.get(pdfBytes) !== currentRevisionId) {
    try {
      return await checkInWorker(input);
    } catch (error) {
      if (!(error instanceof AnalysisWorkerTransportError)) throw error;
      throwIfAborted(signal, OPERATION);
      unavailableWorkerRevisions.set(pdfBytes, currentRevisionId);
    }
  }
  // The already-loaded application can verify the same source when a
  // deployment race or browser policy prevents the worker from loading.
  return evaluateExistingTextUiCapability(input);
}

async function checkInWorker(input: ExistingTextUiEvaluationInput): Promise<ExistingTextUiCapability> {
  const { pdfBytes, signal, ...job } = input;
  if (currentSession?.pdfBytes !== pdfBytes || currentSession.revisionId !== input.currentRevisionId) {
    if (currentSession) closeSession(currentSession, new OperationCancelledError(OPERATION));
    currentSession = openSession(pdfBytes, input.currentRevisionId);
  }

  const session = currentSession;
  clearTimeout(session.idleTimer);
  const id = ++session.sequence;
  const result = new Promise<ExistingTextUiCapability>((resolve, reject) => {
    session.pending.set(id, { resolve, reject });
    const request: ExistingTextAnalysisRequest = { id, input: job };
    // Clone the bytes once. The viewer and mutation session keep their buffer.
    if (id === 1) request.pdfBytes = pdfBytes;
    try {
      session.worker.postMessage(request);
    } catch (error) {
      closeSession(session, new AnalysisWorkerTransportError('Could not send the PDF to the text worker.', { cause: error }));
    }
  });

  return raceWithAbort(result, signal, OPERATION, () => {
    session.pending.delete(id);
    scheduleIdleClose(session);
  });
}
