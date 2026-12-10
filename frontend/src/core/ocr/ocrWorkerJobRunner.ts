import type { OcrRecognitionSettings } from './ocrAreaProcessing';
import { assertOcrOutput, canRunOcrEngine, OCR_ENGINE_UNAVAILABLE } from './ocrOutputPolicy';
import type { OcrEnginePageInput } from './engines/ocrEngineContract';
import type { OcrProfileId } from './ocrProfiles';
import type {
  OcrDocumentResult,
  OcrPageResult,
} from './types';
import type {
  OcrJob,
  OcrJobStatus,
} from './ocrJobTypes';
import type {
  OcrJobRunnerSnapshot,
} from './ocrJobRunner';
import type {
  OcrWorkerClient,
} from './workers/ocrWorkerClient';
import {
  createDefaultOcrWorkerClient,
} from './workers/ocrWorkerClient';
import type {
  OcrWorkerProgressPayload,
} from './workers/ocrWorkerTypes';

export interface RunWorkerOcrJobInput {
  id: string;
  documentFingerprint: string;
  engineId: string;
  requestedProfileId: OcrProfileId;
  languageHints?: readonly string[];
  recognition?: OcrRecognitionSettings;
  pages: OcrEnginePageInput[];
  forceOcr?: boolean;
  signal?: AbortSignal;
  workerClient?: Pick<OcrWorkerClient, 'recognizePages' | 'dispose'>;
  disposeClientAfterRun?: boolean;
  requestTimeoutMs?: number;
  /** The live pipeline consumes progress immediately and does not need a history. */
  retainSnapshots?: boolean;
  onProgress?: (snapshot: OcrJobRunnerSnapshot) => void;
}

export interface RunWorkerOcrJobResult {
  jobId: string;
  result: OcrDocumentResult;
  snapshots: OcrJobRunnerSnapshot[];
}

export class OcrWorkerJobRunnerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OcrWorkerJobRunnerError';
  }
}

export async function runWorkerOcrJob(
  input: RunWorkerOcrJobInput,
): Promise<RunWorkerOcrJobResult> {
  if (!canRunOcrEngine(input.engineId)) throw new OcrWorkerJobRunnerError(OCR_ENGINE_UNAVAILABLE);
  if (input.pages.length === 0) {
    throw new OcrWorkerJobRunnerError('Worker OCR job requires at least one page input.');
  }

  const client = input.workerClient ?? createDefaultOcrWorkerClient({
    requestTimeoutMs: input.requestTimeoutMs,
  });
  const shouldDispose = input.disposeClientAfterRun ?? !input.workerClient;
  const snapshots: OcrJobRunnerSnapshot[] = [];
  const completedPages = new Map<number, OcrPageResult>();

  const emit = (snapshot: OcrJobRunnerSnapshot) => {
    if(input.retainSnapshots!==false)snapshots.push(snapshot);
    input.onProgress?.(snapshot);
  };

  emit(
    createWorkerOcrJobSnapshot({
      id: input.id,
      engineId: input.engineId,
      documentFingerprint: input.documentFingerprint,
      status: 'running',
      completedPages: 0,
      totalPages: input.pages.length,
      message: 'Worker OCR job started.',
    }),
  );

  try {
    const result = await client.recognizePages(
      {
        documentFingerprint: input.documentFingerprint,
        engineId: input.engineId,
        profileId: input.requestedProfileId,
        ...(input.languageHints ? { languageHints: [...input.languageHints] } : {}),
        ...(input.recognition ? { recognition: input.recognition } : {}),
        pages: input.pages,
        forceOcr: input.forceOcr,
      },
      {
        signal: input.signal,
        requestTimeoutMs: input.requestTimeoutMs,
        onProgress: (progress) => {
          if (input.signal?.aborted) return;
          const page = progress.completedPage;
          if (page) completedPages.set(page.pageIndex ?? page.pageNumber - 1, page);
          emit(
            workerProgressToOcrJobSnapshot({
              id: input.id,
              engineId: input.engineId,
              documentFingerprint: input.documentFingerprint,
              progress,
              pages: [...completedPages.values()],
            }),
          );
        },
      },
    );
    assertOcrOutput(result);
    if(result.documentFingerprint!==input.documentFingerprint)throw new Error('OCR worker returned a result for another document.');

    emit(
      createWorkerOcrJobSnapshot({
        id: input.id,
        engineId: input.engineId,
        documentFingerprint: input.documentFingerprint,
        status: 'completed',
        completedPages: result.pages.length,
        totalPages: input.pages.length,
        message: 'Worker OCR job completed.',
        result,
      }),
    );

    return {
      jobId: input.id,
      result,
      snapshots,
    };
  } catch (error) {
    const cancelled = Boolean(input.signal?.aborted)||isAbortLikeError(error);

    emit(
      createWorkerOcrJobSnapshot({
        id: input.id,
        engineId: input.engineId,
        documentFingerprint: input.documentFingerprint,
        status: cancelled ? 'cancelled' : 'failed',
        completedPages: completedPages.size,
        pages: [...completedPages.values()],
        totalPages: input.pages.length,
        message: error instanceof Error
          ? error.message
          : 'Worker OCR job failed.',
      }),
    );

    throw error;
  } finally {
    if (shouldDispose) {
      client.dispose();
    }
  }
}

export function workerProgressToOcrJobSnapshot(input: {
  id: string;
  engineId?: string;
  documentFingerprint: string;
  progress: OcrWorkerProgressPayload;
  pages?: OcrPageResult[];
}): OcrJobRunnerSnapshot {
  const status = workerProgressStatusToJobStatus(input.progress.status);

  return createWorkerOcrJobSnapshot({
    id: input.id,
    engineId: input.engineId,
    documentFingerprint: input.documentFingerprint,
    status,
    completedPages: input.progress.completedPages,
    totalPages: input.progress.totalPages,
    message: input.progress.message,
    pages: input.pages,
  });
}

export function workerProgressStatusToJobStatus(
  status: OcrWorkerProgressPayload['status'],
): OcrJobStatus {
  if (status === 'completed') return 'completed';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled') return 'cancelled';

  return 'running';
}

function createWorkerOcrJobSnapshot(input: {
  id: string;
  engineId?: string;
  documentFingerprint: string;
  status: OcrJobStatus;
  completedPages: number;
  totalPages: number;
  message?: string;
  result?: OcrDocumentResult;
  pages?: OcrPageResult[];
}): OcrJobRunnerSnapshot {
  const totalPages = Math.max(1, input.totalPages);
  const completedPages = Math.max(0, Math.min(input.completedPages, totalPages));

  const partialResult: OcrDocumentResult = input.result ?? {
    documentFingerprint: input.documentFingerprint,
    createdAt: new Date().toISOString(),
    engineId: input.engineId ?? 'worker',
    profileId: 'clean-scan',
    pages: input.pages ?? [],
    diagnostics: [],
  };

  const pageNumbers = Array.from({ length: totalPages }, (_, i) => i + 1);

  const job: OcrJob = {
    id: input.id,
    documentFingerprint: input.documentFingerprint,
    engineId: input.engineId ?? 'worker',
    profileId: 'clean-scan',
    pageIndexes: Array.from({ length: totalPages }, (_, i) => i),
    status: input.status,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    progress: {
      totalPages,
      completedPages,
      failedPages: input.status === 'failed' ? totalPages - completedPages : 0,
    },
    errorMessage: input.status === 'failed' ? input.message : undefined,

    // Compatibility fields:
    documentKey: input.documentFingerprint,
    pageNumbers,
    results: partialResult.pages,
    queuedAt: Date.now(),
    cancelled: input.status === 'cancelled',
  };

  return {
    job,
    partialResult,
    preflight: {
      documentFingerprint: input.documentFingerprint,
      pageDecisions: [],
      queuedPageIndexes: job.pageIndexes ?? [],
      skippedPageIndexes: [],
      diagnostics: [],
    },
    message: input.message,
  };
}

function isAbortLikeError(
  error: unknown,
): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
    || error instanceof Error && /abort|cancel/i.test(error.message);
}
