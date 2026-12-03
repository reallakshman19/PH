import { isOcrTestRuntime, ocrOutputIssue, UNVERIFIED_OCR_NOTICE } from './ocrOutputPolicy';
import type { OcrDocumentResult } from './types';
import { createLegacyUnverifiedCoverage } from './ocrCoverage';
import type { OcrCorrection } from './ocrCorrections';
import type { OcrRegion } from './ocrRegionModel';
import type {
  OcrWriterInsertionQueueState,
} from './ocrWriterInsertion';
import {
  createOcrWriterInsertionQueue,
} from './ocrWriterInsertion';
import type {
  CreateOcrProjectPayloadInput,
  OcrProjectPayloadV1,
} from './ocrProjectCodec';
import {
  createOcrProjectPayload,
  normalizeOcrDocumentResultFingerprint,
  validateOcrProjectPayload,
} from './ocrProjectCodec';
import type { OcrStoreState } from './ocrStore';
import {
  useOcrStore,
} from './ocrStore';

export interface OcrHydrationDiagnostics {
  level: 'info' | 'warning' | 'error';
  code:
    | 'OCR_PROJECT_RESTORED'
    | 'OCR_PROJECT_EXPORT_CREATED'
    | 'NO_OCR_PROJECT_PAYLOAD'
    | 'INVALID_OCR_PROJECT_PAYLOAD'
    | 'DOCUMENT_FINGERPRINT_MISMATCH'
    | 'WRITER_INSERTION_QUEUE_RESTORED'
    | 'OCR_RESULT_QUARANTINED';
  message: string;
}

export interface OcrHydrationResult {
  restored: boolean;
  documentFingerprint: string | null;
  sourceFingerprintMatched: boolean;
  result: OcrDocumentResult | null;
  corrections: OcrCorrection[];
  regions: OcrRegion[];
  writerInsertionQueue: OcrWriterInsertionQueueState;
  diagnostics: OcrHydrationDiagnostics[];
}

export interface HydrateOcrStoreFromProjectPayloadInput {
  payload: OcrProjectPayloadV1 | null | undefined;
  expectedDocumentFingerprint?: string | null;
  store?: OcrStoreState;
  updatedAt?: string;
}

export interface CreateOcrProjectPayloadFromStoreInput {
  documentFingerprint?: string | null;
  store?: OcrStoreState;
  writerInsertionQueue?: OcrWriterInsertionQueueState | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface OcrHydrationSummary {
  hasPayload: boolean;
  documentFingerprint: string | null;
  pages: number;
  corrections: number;
  regions: number;
  writerInsertionCandidates: number;
  searchableWords: number;
}

/** OCR-owned atomic import bridge used by the Writer admission transaction. */
export function snapshotOcrImportState(): OcrStoreState {
  return useOcrStore.getState();
}

export function commitOcrImportState(
  payload: OcrProjectPayloadV1 | null | undefined,
  documentFingerprint: string,
): void {
  if (!payload) {
    useOcrStore.getState().clearOcr();
    return;
  }
  if (payload.manifest.documentFingerprint !== documentFingerprint) {
    throw new Error('OCR project payload belongs to a different source document.');
  }
  const hydrated = hydrateOcrStoreFromProjectPayload({
    payload,
    expectedDocumentFingerprint: documentFingerprint,
  });
  if (!hydrated.restored) {
    throw new Error(
      hydrated.diagnostics[0]?.message ?? 'OCR project state could not be restored.',
    );
  }
}

export function restoreOcrImportState(previous: OcrStoreState): void {
  useOcrStore.setState(previous, true);
}

export function hydrateOcrStoreFromProjectPayload(
  input: HydrateOcrStoreFromProjectPayloadInput,
): OcrHydrationResult {
  const store = input.store ?? useOcrStore.getState();

  if (!input.payload) {
    return {
      restored: false,
      documentFingerprint: null,
      sourceFingerprintMatched: false,
      result: null,
      corrections: [],
      regions: [],
      writerInsertionQueue: createOcrWriterInsertionQueue(),
      diagnostics: [
        {
          level: 'warning',
          code: 'NO_OCR_PROJECT_PAYLOAD',
          message: 'No OCR project payload was supplied for restore.',
        },
      ],
    };
  }

  const validation = validateOcrProjectPayload(input.payload);

  if (!validation.valid) {
    return {
      restored: false,
      documentFingerprint: input.payload.manifest.documentFingerprint,
      sourceFingerprintMatched: false,
      result: null,
      corrections: [],
      regions: [],
      writerInsertionQueue: createOcrWriterInsertionQueue(),
      diagnostics: [
        {
          level: 'error',
          code: 'INVALID_OCR_PROJECT_PAYLOAD',
          message: validation.diagnostics[0]?.message ?? 'Invalid OCR project payload.',
        },
      ],
    };
  }

  const expectedDocumentFingerprint = input.expectedDocumentFingerprint ?? null;
  const payloadDocumentFingerprint = input.payload.manifest.documentFingerprint;

  const diagnostics: OcrHydrationDiagnostics[] = [];

  const hasFingerprintMismatch = Boolean(
    expectedDocumentFingerprint
    && expectedDocumentFingerprint !== payloadDocumentFingerprint,
  );
  const sourceFingerprintMatched = !hasFingerprintMismatch;

  if (hasFingerprintMismatch) {
    diagnostics.push({
      level: 'warning',
      code: 'DOCUMENT_FINGERPRINT_MISMATCH',
      message: `OCR payload fingerprint "${payloadDocumentFingerprint}" differs from expected document fingerprint "${expectedDocumentFingerprint}".`,
    });
  }

  const targetFingerprint = expectedDocumentFingerprint ?? payloadDocumentFingerprint;
  // Assess the original identity before any display normalization.
  const archived = input.payload.result;
  const sourceInvalid = !isOcrTestRuntime() && Boolean(archived
    && (hasFingerprintMismatch || archived.documentFingerprint !== payloadDocumentFingerprint));
  const quarantine = ocrOutputIssue(archived) ?? input.payload.admissionNotice ?? (sourceInvalid ? UNVERIFIED_OCR_NOTICE : null);
  const queueHeld = !isOcrTestRuntime() && input.payload.writerInsertionQueue.candidates.length > 0;
  // V1 queues have no per-candidate recognition provenance, even if the page OCR is real.
  const notice = quarantine ?? (queueHeld
    ? 'Saved OCR Writer selections could not be verified. Review the OCR result and add them again.'
    : null);
  if (notice) diagnostics.push({ level: 'warning', code: 'OCR_RESULT_QUARANTINED', message: notice });
  const corrections = quarantine ? [] : normalizeCorrectionsFingerprint(input.payload.corrections, targetFingerprint);
  const restoredResult = normalizeResultFingerprint(quarantine ? null : archived, targetFingerprint);
  const resultWithCoverage =
    restoredResult && !restoredResult.coverage
      ? {
          ...restoredResult,
          coverage: createLegacyUnverifiedCoverage(restoredResult),
        }
      : restoredResult;

  store.hydrateOcrSession({
    documentFingerprint: targetFingerprint,
    sourceFingerprintMismatch: hasFingerprintMismatch,
    admissionNotice: notice,
    result: resultWithCoverage,
    corrections,
    regions: normalizeRegionsFingerprint(
      input.payload.regions,
      targetFingerprint,
    ),
    updatedAt: input.updatedAt ?? input.payload.manifest.updatedAt,
  });

  diagnostics.push({
    level: 'info',
    code: 'OCR_PROJECT_RESTORED',
    message: 'OCR project payload restored into OCR store.',
  });

  if (resultWithCoverage?.coverage && !resultWithCoverage.coverage.verified) {
    diagnostics.push({
      level: 'warning',
      code: 'OCR_PROJECT_RESTORED',
      message: 'Restored OCR project predates coverage metadata or has unverified coverage.',
    });
  }

  if (!queueHeld && input.payload.writerInsertionQueue.candidates.length > 0) {
    diagnostics.push({
      level: 'info',
      code: 'WRITER_INSERTION_QUEUE_RESTORED',
      message: `${input.payload.writerInsertionQueue.candidates.length} OCR Writer insertion candidate(s) restored for caller/UI handling.`,
    });
  }

  return {
    restored: true,
    documentFingerprint: targetFingerprint,
    sourceFingerprintMatched,
    result: resultWithCoverage,
    corrections,
    regions: normalizeRegionsFingerprint(
      input.payload.regions,
      targetFingerprint,
    ),
    writerInsertionQueue: queueHeld ? createOcrWriterInsertionQueue() : normalizeWriterInsertionQueueFingerprint(
      input.payload.writerInsertionQueue,
      targetFingerprint,
    ),
    diagnostics,
  };
}

export function createOcrProjectPayloadFromStore(
  input: CreateOcrProjectPayloadFromStoreInput = {},
): OcrProjectPayloadV1 {
  const store = input.store ?? useOcrStore.getState();

  const documentFingerprint =
    input.documentFingerprint
    ?? store.documentFingerprint
    ?? store.result?.documentFingerprint
    ?? 'ocr-project';

  const cannotBundle = ocrOutputIssue(store.result) || (!isOcrTestRuntime() && store.result
    && (store.sourceFingerprintMismatch || store.result.documentFingerprint !== documentFingerprint));
  const payloadInput: CreateOcrProjectPayloadInput = {
    documentFingerprint,
    result: cannotBundle ? null : store.result,
    corrections: cannotBundle ? [] : store.corrections,
    regions: store.regions,
    writerInsertionQueue: cannotBundle ? createOcrWriterInsertionQueue() : input.writerInsertionQueue ?? createOcrWriterInsertionQueue(),
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
  };

  return createOcrProjectPayload(payloadInput);
}

export function summarizeOcrProjectPayload(
  payload: OcrProjectPayloadV1 | null | undefined,
): OcrHydrationSummary {
  if (!payload) {
    return {
      hasPayload: false,
      documentFingerprint: null,
      pages: 0,
      corrections: 0,
      regions: 0,
      writerInsertionCandidates: 0,
      searchableWords: 0,
    };
  }

  return {
    hasPayload: true,
    documentFingerprint: payload.manifest.documentFingerprint,
    pages: payload.result?.pages.length ?? 0,
    corrections: payload.corrections.length,
    regions: payload.regions.length,
    writerInsertionCandidates: payload.writerInsertionQueue.candidates.length,
    searchableWords: payload.result?.pages.reduce(
      (sum, page) => sum + (page.words?.length ?? 0),
      0,
    ) ?? 0,
  };
}

export function normalizeOcrProjectPayloadForDocument(
  payload: OcrProjectPayloadV1,
  documentFingerprint: string,
): OcrProjectPayloadV1 {
  return createOcrProjectPayload({
    documentFingerprint,
    result: normalizeResultFingerprint(payload.result, documentFingerprint),
    corrections: normalizeCorrectionsFingerprint(payload.corrections, documentFingerprint),
    regions: normalizeRegionsFingerprint(payload.regions, documentFingerprint),
    writerInsertionQueue: normalizeWriterInsertionQueueFingerprint(
      payload.writerInsertionQueue,
      documentFingerprint,
    ),
    createdAt: payload.manifest.createdAt,
    updatedAt: payload.manifest.updatedAt,
  });
}

function normalizeResultFingerprint(
  result: OcrDocumentResult | null,
  documentFingerprint: string,
): OcrDocumentResult | null {
  return result
    ? normalizeOcrDocumentResultFingerprint(result, documentFingerprint)
    : null;
}

function normalizeCorrectionsFingerprint(
  corrections: OcrCorrection[],
  documentFingerprint: string,
): OcrCorrection[] {
  return corrections.map((correction) => ({
    ...correction,
    documentFingerprint,
    bbox: { ...correction.bbox },
  }));
}

function normalizeRegionsFingerprint(
  regions: OcrRegion[],
  documentFingerprint: string,
): OcrRegion[] {
  return regions.map((region) => ({
    ...region,
    documentFingerprint,
    bbox: { ...region.bbox },
  }));
}

function normalizeWriterInsertionQueueFingerprint(
  queue: OcrWriterInsertionQueueState,
  documentFingerprint: string,
): OcrWriterInsertionQueueState {
  return {
    candidates: queue.candidates.map((candidate) => ({
      ...candidate,
      element: {
        ...candidate.element,
        documentFingerprint,
        rect: { ...candidate.element.rect },
        style: { ...candidate.element.style },
        assetIds: candidate.element.assetIds
          ? [...candidate.element.assetIds]
          : undefined,
      },
      diagnostics: candidate.diagnostics.map((diagnostic) => ({
        ...diagnostic,
      })),
    })),
  };
}
