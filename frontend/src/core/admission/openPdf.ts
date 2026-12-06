import { activeCadSheet, confirmStandaloneCadDiscard } from '@/core/engineering-canvas/standaloneDocument';
import { useToastStore } from '@/core/toast/store';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { BrowserFileSource } from '@/adapters/document-source/BrowserFileSource';
import {
  getBrowserWorkingRevisionStore,
} from '@/adapters/revision-store/browserWorkingRevisionStore';
import {
  getBrowserHistoryJournalStore,
} from '@/adapters/history-journal/browserHistoryJournalStore';
import {
  isOperationCancelledError,
  OperationCancelledError,
  raceWithAbort,
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import {
  materializeDocumentSource,
} from '@/core/document-source/materialize';
import {
  registerDocumentSource,
  releaseDocumentSource,
} from '@/core/document-source/registry';
import {
  ensureStoredRevision,
} from '@/core/revision-store/ensureRevision';
import {
  acquireRevisionStoreExclusiveLease,
  acquireRevisionStoreGcBlockerLease,
  type RevisionStoreExclusiveLease,
} from '@/core/revision-store/exclusion';
import {
  installActiveSessionRevisionGcBlocker,
} from '@/core/revision-store/sessionGcBlocker';
import {
  registerWorkingRevisionStore,
} from '@/core/revision-store/registry';
import {
  registerHistoryJournalStore,
  rememberConfirmedHistoryManifest,
  retainInitialHistoryManifest,
  persistVolatileHistoryManifest,
} from '@/core/document-history/journal/registry';
import type {
  HistoryJournalStore,
} from '@/core/document-history/journal/store';
import {
  createHistoryJournalId,
  createInitialHistoryJournalManifest,
} from '@/core/document-history/journal/types';
import type {
  WorkingRevisionStore,
} from '@/core/revision-store/types';
import { log, error as logError, warn } from '@/core/logger/service';
import { buildPageGraphFromPdfBytes } from '@/core/pages/pageGraphAdmission';
import type { PageGraph, PageNode } from '@/core/pages/types';
import type { OpenDocumentPayload } from '@/core/session/store';
import { useSessionStore } from '@/core/session/store';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent } from '@/core/session/mutationOwner';
import { beginDocumentOpenIntent, isDocumentOpenIntentCurrent } from '@/core/session/documentOpenIntent';
import { sortAdmissionDiagnostics } from './diagnostics';
import {
  classifyPdfPasswordError,
  clearPdfPasswordForDocumentKey,
  getPdfPasswordForDocumentKey,
} from '@/core/pdf/passwordRegistry';
import { assertAdmissionCommitAllowed } from './operation';
import { createAdmissionPolicy, evaluateAdmissionMetric } from './policy';
import type {
  AdmissionDiagnostic,
  AdmissionEvidence,
  AdmissionMeasuredValue,
  AdmissionOutcomeCode,
  AdmissionResult,
} from './types';

export type PrimaryPdfInputSource =
  | 'LANDING_DROP'
  | 'TOOLBAR_PICKER'
  | 'WORKSPACE_PICKER'
  | 'FILE_ADAPTER'
  | 'NEW_BLANK_DOCUMENT';

export interface OpenedPdfDocument {
  readonly source: PrimaryPdfInputSource;
  readonly sourceId: string;
  readonly revisionStoreId: string;
  readonly originalRevisionId: string;
  readonly activeRevisionId: string;
  readonly historyJournalStoreId: string | null;
  readonly historyJournalId: string | null;
  readonly historyJournalPersistent: boolean;
  readonly documentKey: string;
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly pageCount: number;
  readonly pageGraph: PageGraph<PageNode>;
  readonly saveHandle: FileSystemFileHandle | null;
  readonly isEncryptedSource?: boolean;
}

export interface OpenPdfFileOptions {
  readonly signal?: AbortSignal;
  /** Password supplied to decrypt a password-protected PDF in PDF.js. */
  readonly password?: string;
  /** Shared intent for a staged project or an ordinary user Open. */
  readonly openIntent?: number;
  /** Only actual user Open routes opt in; inner source admission never recurses. */
  readonly recoverEditableWriter?: boolean;
  readonly writerRecoveryBlocked?: boolean;
  /** Editable projects must have durable history metadata before publication. */
  readonly requireHistoryJournal?: boolean;
  /** Prepare all destination models synchronously before replacing session resources. */
  readonly preparePublication?: (payload: OpenDocumentPayload) => () => void;
  readonly assertSourceCurrent?: () => void;
  readonly saveHandle?: FileSystemFileHandle | null;
  /** Raw outer file fingerprint when admitting a recovered inner Writer PDF. */
  readonly saveFileFingerprint?: string;
  readonly commit?: (payload: OpenDocumentPayload) => void;
  readonly buildPageGraph?: typeof buildPageGraphFromPdfBytes;
  /** Test/host override; production resolves the browser OPFS/memory store. */
  readonly workingRevisionStore?: WorkingRevisionStore;
  /** Test/host override; production resolves IndexedDB with memory fallback. */
  readonly historyJournalStore?: HistoryJournalStore;
}

export const PRIMARY_PDF_OPEN_POLICY = createAdmissionPolicy({
  profileId: 'OPEN_PDF',
  policyVersion: 'file-adapter-single-pdf-100-mib-v1',
  authority: {
    kind: 'EXISTING_SOURCE_POLICY',
    sourceId: 'FileAdapter.MAX_PDF_SIZE_BYTES',
  },
  limits: {
    SOURCE_BYTES: FileAdapter.MAX_PDF_SIZE_BYTES,
  },
  archivePath: {
    caseMode: 'sensitive',
    unicodeMode: 'preserve',
  },
});

let latestOpenGeneration = 0;

export async function admitAndOpenPdfFile(
  file: File,
  source: PrimaryPdfInputSource,
  options: OpenPdfFileOptions = {},
): Promise<AdmissionResult<OpenedPdfDocument>> {
  const intent = options.openIntent ?? beginDocumentOpenIntent();
  const sourceOwner = captureDocumentMutationOwner();
  const generation = ++latestOpenGeneration;
  const current = () => generation === latestOpenGeneration
    && isDocumentOpenIntentCurrent(intent)
    && isDocumentMutationOwnerCurrent(sourceOwner);
  const assertCurrent = () => {
    if (!current()) throw new OperationCancelledError('PDF open superseded by another document operation');
    options.assertSourceCurrent?.();
  };
  const measurements: AdmissionMeasuredValue[] = [
    {
      metric: 'SOURCE_BYTES',
      actual: file.size,
      limit: FileAdapter.MAX_PDF_SIZE_BYTES,
      unit: 'bytes',
    },
  ];
  const diagnostics: AdmissionDiagnostic[] = [];
  const sourceId =
    `primary-pdf:${generation}:${file.size}`;
  let registeredSourceId: string | null = null;
  let provisionalJournal: {
    store: HistoryJournalStore;
    journalId: string;
  } | null = null;
  let provisionalRevisionGcBlocker:
    RevisionStoreExclusiveLease | null =
      null;

  const sizeDiagnostic = evaluateAdmissionMetric(
    PRIMARY_PDF_OPEN_POLICY,
    'SOURCE_BYTES',
    file.size,
    'bytes',
  );
  if (sizeDiagnostic) {
    diagnostics.push({ ...sizeDiagnostic, phase: 'METADATA_PREFLIGHT' });
    return reject('REJECTED_POLICY_LIMIT', source, measurements, diagnostics);
  }

  const hasPdfExtension = file.name.toLowerCase().endsWith('.pdf');
  const hasPdfMime = file.type.toLowerCase() === 'application/pdf';
  if (!hasPdfExtension && !hasPdfMime) {
    diagnostics.push({
      severity: 'error',
      code: 'PDF_METADATA_TYPE_MISMATCH',
      phase: 'METADATA_PREFLIGHT',
      message: `File ${file.name || '(unnamed)'} is not identified as a PDF by extension or MIME type.`,
    });
    return reject('REJECTED_INVALID_FORMAT', source, measurements, diagnostics);
  }
  if (!hasPdfExtension) {
    diagnostics.push({
      severity: 'warning',
      code: 'PDF_EXTENSION_MISMATCH',
      phase: 'METADATA_PREFLIGHT',
      message: `File ${file.name || '(unnamed)'} has PDF MIME metadata but no .pdf extension.`,
    });
  }
  if (!hasPdfMime) {
    diagnostics.push({
      severity: 'warning',
      code: 'PDF_MIME_MISMATCH',
      phase: 'METADATA_PREFLIGHT',
      message: `File ${file.name || '(unnamed)'} has a .pdf extension but MIME type ${file.type || 'unknown'}.`,
    });
  }

  try {
    throwIfAborted(
      options.signal,
      'open PDF: metadata preflight',
    );
    const documentSource = new BrowserFileSource({
      id: sourceId,
      file,
    });
    const signatureBytes = await raceWithAbort(
      documentSource.read(
        0,
        Math.min(file.size, 1024),
      ),
      options.signal,
      'open PDF: signature range read',
    );

    if (!hasPdfSignature(signatureBytes)) {
      diagnostics.push({
        severity: 'error',
        code: 'PDF_SIGNATURE_MISSING',
        phase: 'FORMAT_IDENTIFICATION',
        message: `File ${file.name || '(unnamed)'} does not contain a PDF header signature.`,
      });
      return reject('REJECTED_INVALID_FORMAT', source, measurements, diagnostics);
    }

    const bytes = await materializeDocumentSource(
      documentSource,
      {
        signal: options.signal,
        maxBytes: FileAdapter.MAX_PDF_SIZE_BYTES,
      },
    );

    const documentKey = await raceWithAbort(
      FileAdapter.hashBytes(bytes),
      options.signal,
      'open PDF: hash document',
    );

    // The outer PDF has passed the same bounded source and signature checks as
    // ordinary PDF admission. Stage any reserved attachment before publication.
    if (options.recoverEditableWriter && !options.commit) {
      assertCurrent();
      const { tryOpenEmbeddedWriterPdf } = await import('@/core/writer-v2/export/projectImportController');
      const stillOpening = () => {
        if (!isDocumentOpenIntentCurrent(intent) || !isDocumentMutationOwnerCurrent(sourceOwner)) {
          throw new OperationCancelledError('PDF open superseded by another document operation');
        }
        options.assertSourceCurrent?.();
      };
      try {
        const editable = await tryOpenEmbeddedWriterPdf(bytes, file.name, source, {
          signal: options.signal, openIntent: intent, saveHandle: options.saveHandle,
          saveFileFingerprint: options.saveHandle ? documentKey : undefined, assertSourceCurrent: stillOpening,
        });
        if (editable) return editable;
      } catch (error) {
        if (isOperationCancelledError(error)) throw error;
        throwIfAborted(options.signal, 'editable Writer recovery fallback');
        stillOpening();
        warn('writer', 'Embedded Writer recovery failed; opening the viewable PDF', { error: String(error) });
        const fallback = await admitAndOpenPdfFile(file, source, {
          ...options, openIntent: intent, recoverEditableWriter: false, writerRecoveryBlocked: true,
          preparePublication: (await import('@/core/writer-v2/export/projectImportController')).preparePlainWriterPdfPublication,
        });
        if (fallback.outcome === 'ACCEPTED') useToastStore.getState().addToast({
          type: 'error', title: 'Writer layer could not be restored',
          message: 'The PDF is open for viewing. Save is blocked to protect the embedded Writer data.',
        });
        return fallback;
      }
      assertCurrent();
    }

    let pageGraph: PageGraph<PageNode>;
    try {
      const buildPageGraph = options.buildPageGraph ?? buildPageGraphFromPdfBytes;
      pageGraph = options.password !== undefined
        ? await buildPageGraph(bytes, documentKey, options.signal, { password: options.password })
        : await buildPageGraph(bytes, documentKey, options.signal);
    } catch (error) {
      if (isOperationCancelledError(error)) throw error;
      const passwordErrorKind = classifyPdfPasswordError(error);
      if (passwordErrorKind) {
        clearPdfPasswordForDocumentKey(documentKey);
        diagnostics.push({
          severity: 'error',
          code: passwordErrorKind === 'incorrect-password'
            ? 'PDF_PASSWORD_INCORRECT'
            : 'PDF_PASSWORD_REQUIRED',
          phase: 'VALIDATION',
          message: passwordErrorKind === 'incorrect-password'
            ? `Incorrect password for ${file.name || '(unnamed)'}. Please try again.`
            : `File ${file.name || '(unnamed)'} is password-protected and requires a password to open.`,
        });
        return reject('REJECTED_INVALID_FORMAT', source, measurements, diagnostics);
      }
      diagnostics.push({
        severity: 'error',
        code: 'PDF_PARSE_FAILED',
        phase: 'VALIDATION',
        message: `File ${file.name || '(unnamed)'} could not be parsed as a PDF.`,
      });
      return reject('REJECTED_INVALID_FORMAT', source, measurements, diagnostics);
    }

    const pageCount = pageGraph.pages.length;
    measurements.push({
      metric: 'PDF_PAGE_COUNT',
      actual: pageCount,
      unit: 'count',
    });
    if (!Number.isInteger(pageCount) || pageCount < 1) {
      diagnostics.push({
        severity: 'error',
        code: 'PDF_PAGE_COUNT_INVALID',
        phase: 'VALIDATION',
        message: `File ${file.name || '(unnamed)'} does not contain a valid page count.`,
      });
      return reject('REJECTED_INVALID_FORMAT', source, measurements, diagnostics);
    }

    assertAdmissionCommitAllowed(options.signal, 'open admitted PDF');
    if (!current()) {
      diagnostics.push({
        severity: 'info',
        code: 'ADMISSION_STALE_OPERATION',
        phase: 'COMMIT',
        message: 'A newer PDF open operation superseded this result before commit.',
      });
      return reject('CANCELLED', source, measurements, diagnostics);
    }

    const revisionSelection =
      options.workingRevisionStore
        ? {
            store: options.workingRevisionStore,
            backend: options.workingRevisionStore.kind,
          }
        : await getBrowserWorkingRevisionStore();
    const revisionStore = revisionSelection.store;
    registerWorkingRevisionStore(revisionStore);

    const revisionLease =
      await acquireRevisionStoreExclusiveLease({
        storeId: revisionStore.id,
      });

    try {
    const initialRevision = await ensureStoredRevision({
      store: revisionStore,
      revisionId: documentKey,
      source: documentSource,
      signal: options.signal,
    });

    assertAdmissionCommitAllowed(
      options.signal,
      'open admitted PDF after working revision publish',
    );
    if (!current()) {
      diagnostics.push({
        severity: 'info',
        code: 'ADMISSION_STALE_OPERATION',
        phase: 'COMMIT',
        message: 'A newer PDF open operation superseded this result after revision publication.',
      });
      return reject(
        'CANCELLED',
        source,
        measurements,
        diagnostics,
      );
    }

    let historyJournalStoreId: string | null = null;
    let historyJournalId: string | null = null;
    let historyJournalPersistent = false;

    try {
      const journalSelection =
        options.historyJournalStore
          ? {
              store: options.historyJournalStore,
              backend:
                options.historyJournalStore.capabilities.persistent
                  ? 'indexeddb' as const
                  : 'memory' as const,
            }
          : await getBrowserHistoryJournalStore();
      const journalStore = journalSelection.store;
      registerHistoryJournalStore(journalStore);

      const journalId = createHistoryJournalId();
      const manifest = createInitialHistoryJournalManifest({
        journalId,
        revisionStoreId: revisionStore.id,
        revisionId: initialRevision.revisionId,
        fileName: file.name,
      });
      provisionalJournal = { store: journalStore, journalId };
      let primarySaved=false;
      let recoverySaved=false;
      try{
        await raceWithAbort(journalStore.save(manifest),options.signal,'open PDF: initialize history journal');
        rememberConfirmedHistoryManifest(journalStore,manifest);
        primarySaved=true;
      }catch(cause){
        if(isOperationCancelledError(cause))throw cause;
        retainInitialHistoryManifest(journalStore,manifest);
        recoverySaved=await persistVolatileHistoryManifest(journalStore.id,journalId);
        warn('history',recoverySaved?'Initial history retained in independent recovery storage':'Initial history retained in this session',{journalId,reason:String(cause)});
      }

      historyJournalStoreId = journalStore.id;
      historyJournalId = journalId;
      // Until the primary is reconciled the existing revision lease protects
      // even a session-only admission chain.
      historyJournalPersistent = primarySaved&&journalStore.capabilities.persistent;
      provisionalJournal = {
        store: journalStore,
        journalId,
      };
    } catch (journalError) {
      if (isOperationCancelledError(journalError) || options.requireHistoryJournal) {
        throw journalError;
      }
      if (provisionalJournal) {
        try { await provisionalJournal.store.remove(provisionalJournal.journalId); } catch { /* best-effort cleanup */ }
        provisionalJournal = null;
      }
      warn(
        'history',
        'History journal initialization failed; opening PDF without recovery journal metadata',
        {
          fileName: file.name,
          error: String(journalError),
        },
      );
    }

    if (
      revisionStore.capabilities.persistent
      && !historyJournalPersistent
    ) {
      provisionalRevisionGcBlocker =
        await acquireRevisionStoreGcBlockerLease(
          revisionStore.id,
        );
    }

    assertAdmissionCommitAllowed(
      options.signal,
      'open admitted PDF after history journal initialization',
    );
    if (!current()) {
      if (provisionalJournal) {
        try {
          await provisionalJournal.store.remove(
            provisionalJournal.journalId,
          );
        } catch (cleanupError) {
          warn(
            'history',
            'Unable to remove stale provisional history journal',
            {
              journalId: provisionalJournal.journalId,
              error: String(cleanupError),
            },
          );
        }
        provisionalJournal = null;
      }
      provisionalRevisionGcBlocker?.release();
      provisionalRevisionGcBlocker = null;
      diagnostics.push({
        severity: 'info',
        code: 'ADMISSION_STALE_OPERATION',
        phase: 'COMMIT',
        message: 'A newer PDF open operation superseded this result after history journal initialization.',
      });
      return reject(
        'CANCELLED',
        source,
        measurements,
        diagnostics,
      );
    }

    const saveHandle = options.saveHandle ?? null;
    const isEncryptedSource =
      options.password !== undefined
      || Boolean(getPdfPasswordForDocumentKey(documentKey));

    registerDocumentSource(documentSource);
    registeredSourceId = sourceId;

    const payload: OpenDocumentPayload = {
      documentKey,
      sourceId,
      revisionStoreId: revisionStore.id,
      originalRevisionId: initialRevision.revisionId,
      activeRevisionId: initialRevision.revisionId,
      historyJournalStoreId,
      historyJournalId,
      historyJournalPersistent,
      fileName: file.name,
      bytes,
      pageCount,
      pageGraph,
      saveHandle,
      ...(saveHandle ? { saveFileFingerprint: options.saveFileFingerprint ?? documentKey } : {}),
      ...(options.writerRecoveryBlocked ? { writerRecoveryBlocked: true } : {}),
      ...(isEncryptedSource ? { isEncryptedSource: true } : {}),
    };
    assertCurrent();
    if (options.requireHistoryJournal && (!historyJournalStoreId || !historyJournalId)) {
      throw new Error('Editable Writer project requires an initialized history journal.');
    }
    let prepare = options.preparePublication;
    if (options.recoverEditableWriter && !options.commit && !prepare) {
      const { preparePlainWriterPdfPublication } = await import('@/core/writer-v2/export/projectImportController');
      assertCurrent();
      prepare = preparePlainWriterPdfPublication;
    }
    const publish = prepare?.(payload);
    assertAdmissionCommitAllowed(options.signal, 'publish admitted PDF');
    assertCurrent();
    const commitsToSession =
      options.commit === undefined;
    // Check at the point of publication, after validation/password handling. A
    // validated embedded-Writer PDF also reaches this path via inner admission.
    // New Blank has already offered its own replacement dialog.
    if (commitsToSession && source !== 'NEW_BLANK_DOCUMENT' && activeCadSheet()) {
      if (!confirmStandaloneCadDiscard()) {
        throw new OperationCancelledError('Keep editing the standalone CAD drawing.');
      }
      assertCurrent();
    }
    const commit =
      options.commit
      ?? useSessionStore.getState()
        .openDocument;
    commit(payload);
    registeredSourceId = null;
    provisionalJournal = null;

    if (commitsToSession) {
      installActiveSessionRevisionGcBlocker(
        provisionalRevisionGcBlocker,
      );
    } else {
      provisionalRevisionGcBlocker?.release();
    }
    provisionalRevisionGcBlocker = null;
    // No asynchronous gap between canonical session admission and model publication.
    // Never restore references to the already released previous session on failure.
    publish?.();

    const value: OpenedPdfDocument = Object.freeze({
      source,
      sourceId,
      revisionStoreId: revisionStore.id,
      originalRevisionId: initialRevision.revisionId,
      activeRevisionId: initialRevision.revisionId,
      historyJournalStoreId,
      historyJournalId,
      historyJournalPersistent,
      documentKey,
      fileName: file.name,
      bytes,
      pageCount,
      pageGraph,
      saveHandle,
      ...(isEncryptedSource ? { isEncryptedSource: true } : {}),
    });
    const evidence = createEvidence(measurements, diagnostics);

    log('session', 'Primary PDF admitted and opened', {
      source,
      fileName: file.name,
      sourceBytes: file.size,
      pageCount,
      documentKey,
      workingRevisionBackend: revisionStore.kind,
      activeRevisionId: initialRevision.revisionId,
      historyJournalBackend:
        historyJournalStoreId
          ? historyJournalPersistent
            ? 'indexeddb'
            : 'memory'
          : 'unavailable',
      historyJournalId,
    });

    return Object.freeze({
      outcome: 'ACCEPTED',
      value,
      evidence,
    });
    } finally {
      revisionLease.release();
    }
  } catch (error) {
    provisionalRevisionGcBlocker?.release();
    provisionalRevisionGcBlocker = null;

    if (provisionalJournal) {
      try {
        await provisionalJournal.store.remove(
          provisionalJournal.journalId,
        );
      } catch (cleanupError) {
        warn(
          'history',
          'Unable to remove provisional history journal after admission failure',
          {
            journalId: provisionalJournal.journalId,
            error: String(cleanupError),
          },
        );
      }
      provisionalJournal = null;
    }

    if (registeredSourceId) {
      releaseDocumentSource(registeredSourceId);
      registeredSourceId = null;
    }

    if (isOperationCancelledError(error)) {
      diagnostics.push({
        severity: 'info',
        code: 'ADMISSION_CANCELLED',
        phase: 'COMMIT',
        message: 'PDF opening was cancelled before session commit.',
      });
      return reject('CANCELLED', source, measurements, diagnostics);
    }

    diagnostics.push({
      severity: 'error',
      code: 'ADMISSION_INTERNAL_FAILURE',
      phase: 'VALIDATION',
      message: error instanceof Error ? error.message : String(error),
    });
    logError('session', 'Primary PDF admission failed', {
      source,
      fileName: file.name,
      error: String(error),
    });
    return reject('FAILED_INTERNAL', source, measurements, diagnostics);
  }
}

export function firstAdmissionErrorMessage(
  result: AdmissionResult<unknown>,
): string | null {
  return result.evidence.diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message
    ?? null;
}

function hasPdfSignature(bytes: Uint8Array): boolean {
  const signature = [0x25, 0x50, 0x44, 0x46, 0x2d];
  const searchLength = Math.min(bytes.length, 1024);
  for (let index = 0; index <= searchLength - signature.length; index += 1) {
    let matches = true;
    for (let offset = 0; offset < signature.length; offset += 1) {
      if (bytes[index + offset] !== signature[offset]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}

function reject(
  outcome: Exclude<AdmissionOutcomeCode, 'ACCEPTED'>,
  source: PrimaryPdfInputSource,
  measurements: readonly AdmissionMeasuredValue[],
  diagnostics: readonly AdmissionDiagnostic[],
): AdmissionResult<never> {
  const evidence = createEvidence(measurements, diagnostics);
  warn('session', 'Primary PDF admission did not commit', {
    source,
    outcome,
    diagnostics: evidence.diagnostics.map((diagnostic) => diagnostic.code),
  });
  return Object.freeze({ outcome, evidence });
}

function createEvidence(
  measurements: readonly AdmissionMeasuredValue[],
  diagnostics: readonly AdmissionDiagnostic[],
): AdmissionEvidence {
  return Object.freeze({
    profileId: PRIMARY_PDF_OPEN_POLICY.profileId,
    policyVersion: PRIMARY_PDF_OPEN_POLICY.policyVersion,
    authority: PRIMARY_PDF_OPEN_POLICY.authority,
    measurements: Object.freeze(measurements.map((measurement) => Object.freeze({ ...measurement }))),
    diagnostics: Object.freeze(
      sortAdmissionDiagnostics(diagnostics).map((diagnostic) => Object.freeze({ ...diagnostic })),
    ),
  });
}
