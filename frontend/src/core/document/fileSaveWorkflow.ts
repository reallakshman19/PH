import { flushWriterEditorForSave } from '@/core/writer-v2/editor/flushWriterEditor';
// Load these exporters with the app shell. A Pages rollout can remove a
// previous build's hashed chunks while a tab still holds unsaved Writer edits.
import { exportCurrentWriterPdf } from '@/core/writer-v2/export/exportCurrentWriterPdf';
import { exportPdfHubWriterProject } from '@/core/writer-v2/export/projectZip';
import { exportRoundTripWriterPdf } from '@/core/writer-v2/export/roundTripPdfExport';
import { captureWriterOutputSnapshot, isWriterOutputSnapshotCurrent } from '@/core/writer-v2/export/writerOutputSnapshot';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { PdfDiskWriteError } from '@/adapters/file/PdfDiskWriteError';
import {
  admitAndOpenPdfFile,
  firstAdmissionErrorMessage,
} from '@/core/admission/openPdf';
import { openWithPasswordRetry } from '@/core/pdf/passwordPromptBridge';
import { useSessionStore } from '@/core/session/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { getVerifiedNativeAuthorization } from './nativeSaveAuthorization';
export { getVerifiedNativeAuthorization } from './nativeSaveAuthorization';
import { saveAnnotations } from '@/core/annotations/persistence';
import { planAnnotationRecoveryImport } from './annotationRecoveryImport';
import { nativeResourceIds,journalNativeResourceIds,exportNativeResources,restoreNativeResources } from '@/core/pdf-annotations/nativeClipboardRecovery';
import {useHistoryStore} from '@/core/document-history/store';
import { writeAnnotationRecoveryDraft, readAnnotationRecoveryDraft, readDisputedAnnotationRecoveryDrafts } from './annotationRecoveryDraft';
import { writerRecoveryStorage } from '@/core/writer-v2/persistence/writerRecoveryStorage';
import { resolveHistoryJournalStore as resolveRecoveryHistoryStore } from '@/core/document-history/journal/registry';
import { loadAppBookmarks } from '@/core/bookmarks/persistence';
import type { AppBookmark } from '@/core/bookmarks/types';
import { useAcroFormStore } from '@/core/pdf-forms/store';
import { useCalloutStore } from '@/core/callout/store';
import { composeCommittedPdf, composeEditablePdf } from '@/core/document/commitPipeline';
import { enqueueDocumentOperation } from '@/core/commands/documentOperationQueue';
import {
  assertDocumentMutationOwner,
  captureDocumentMutationOwner,
  isDocumentMutationOwnerCurrent,
  type DocumentMutationOwner,
} from '@/core/session/mutationOwner';
import { error as logError, warn } from '@/core/logger/service';
import type { Toast } from '@/core/toast/store';

export type AddToastFn = (toast: Omit<Toast, 'id'>) => void;

type EditableSaveStage = 'preflight' | 'compose' | 'writer' | 'recovery' | 'delivery';

class EditableSaveSnapshotChangedError extends Error {
  constructor() {
    super('Cannot safely save: the document changed during Save. Retry to include the latest edits.');
  }
}

/** This path only runs after a failed Save. Confirm retained bytes are
 * reopenable before offering an automatic recovery, not merely non-empty. */
async function isReopenableRecoveryPdf(bytes: Uint8Array, pageCount: number): Promise<boolean> {
  try {
    const { PDFDocument } = await import('pdf-lib');
    const reopened = await PDFDocument.load(bytes);
    return pageCount > 0 && reopened.getPageCount() === pageCount;
  } catch {
    return false;
  }
}

const editableSaveFailure: Record<EditableSaveStage, string> = {
  preflight: 'Could not finish preparing the current edits. No PDF was written.',
  compose: 'Could not build the editable PDF from the current document. No PDF was written.',
  writer: 'Could not add the editable Writer layer. No PDF was written.',
  recovery: 'Could not update local annotation recovery data. No PDF was written.',
  delivery: 'Could not deliver the prepared PDF. Edits remain unsaved.',
};

const diskWriteFailure = {
  open: 'The selected file could not be opened for writing.',
  write: 'The prepared PDF could not be written to the selected file.',
  close: 'The browser could not finish saving the selected file.',
};

export function isFileHandleAccessError(err: unknown): boolean {
  if (!(err instanceof DOMException)) {
    return false;
  }
  return err.name === 'NotReadableError' || err.name === 'NotAllowedError' || err.name === 'NotFoundError';
}

export async function openPdfFromPicker(addToast: AddToastFn): Promise<void> {
  try {
    const [picked] = await FileAdapter.pickPdfFileSources(false);
    if (!picked) {
      return;
    }

    const { result, cancelledByPasswordPrompt } = await openWithPasswordRetry(
      (password) => admitAndOpenPdfFile(picked.file, 'TOOLBAR_PICKER', {
        saveHandle: picked.handle ?? null,
        recoverEditableWriter: true,
        ...(password !== undefined ? { password } : {}),
      }),
      picked.file.name,
    );
    if (result.outcome !== 'ACCEPTED' && result.outcome !== 'CANCELLED' && !cancelledByPasswordPrompt) {
      addToast({
        type: 'error',
        title: 'Unable to Open PDF',
        message: firstAdmissionErrorMessage(result) ?? 'The selected file was not accepted.',
      });
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return;
    }
    logError('session', 'Failed to select PDF from picker', { error: String(err) });
    addToast({
      type: 'error',
      title: 'Unable to Open PDF',
      message: 'The file picker could not open the selected PDF.',
    });
  }
}

async function loadCustomBookmarksForSave(
  documentKey: string | null | undefined,
): Promise<AppBookmark[]> {
  if (!documentKey || typeof indexedDB === 'undefined') {
    return [];
  }
  try {
    return await loadAppBookmarks(documentKey);
  } catch (err) {
    warn('session', 'Unable to load custom bookmarks for PDF outline export', {
      documentKey,
      error: String(err),
    });
    return [];
  }
}

export async function buildCurrentFlattenedPdf(options: { preserveFileAttachments?: boolean } = {}): Promise<{ bytes: Uint8Array; warnings?: string[] }> {
  const owner = captureDocumentMutationOwner();
  await flushWriterEditorForSave();
  assertDocumentMutationOwner(owner);
  const session = useSessionStore.getState();
  const writerState = useWriterV2Store.getState();
  const blank = writerState.documentMeta?.mode === 'blankDocument';
  if (blank) {
    return { bytes: await exportCurrentWriterPdf({ snapshot: captureWriterOutputSnapshot('verified-save') }) };
  }
  const workingBytes = session.workingBytes;
  if (!workingBytes) throw new Error('No working PDF is loaded');
  const warnings: string[] = [];
  if (session.isEncryptedSource) return {
    bytes: workingBytes, warnings: ['Password-protected source retained unchanged; pending edits were not applied.'],
  };
  let writer: ReturnType<typeof captureWriterOutputSnapshot> | null = null;
  if (session.writerRecoveryBlocked) warnings.push('Embedded Writer layer could not be restored; original source retained.');
  else if (writerState.elements.length || writerState.assetRecords.length) {
    try { writer = captureWriterOutputSnapshot('recovery-copy'); }
    catch (cause) { warnings.push('Writer layer remains in the open document: ' + String(cause)); }
  }
  const annotations = useAnnotationStore.getState();
  const legacyElements = useCalloutStore.getState().elements;
  const acroFormState = useAcroFormStore.getState();
  const formFieldValues =
    acroFormState.documentKey === session.documentKey && acroFormState.dirtyFieldNames.length > 0
      ? acroFormState.getChangedFieldValues() : undefined;
  const assertCurrent = () => {
    assertDocumentMutationOwner(owner);
    if ((writer && !isWriterOutputSnapshotCurrent(writer))
      || useWriterV2Store.getState().elements !== writerState.elements
      || useWriterV2Store.getState().assetRecords !== writerState.assetRecords
      || useAnnotationStore.getState().annotations !== annotations.annotations
      || useAnnotationStore.getState().nativeDeletionTombstones !== annotations.nativeDeletionTombstones
      || useCalloutStore.getState().elements !== legacyElements
      || useAcroFormStore.getState().values !== acroFormState.values) {
      throw new Error('The document changed during export. Start the export again.');
    }
  };
  let nativeDeletionAuthorization: Awaited<ReturnType<typeof getVerifiedNativeAuthorization>> | undefined;
  let nativeAuthorizationWarning: string | undefined;
  try { nativeDeletionAuthorization = await getVerifiedNativeAuthorization(); }
  catch (cause) { nativeAuthorizationWarning = String(cause); }
  const customBookmarks = await loadCustomBookmarksForSave(session.documentKey);
  assertCurrent();
  const base = await composeCommittedPdf({
    baseBytes: workingBytes,
    annotations: annotations.annotations,
    writerElements: legacyElements,
    replaceManagedAnnotations: true,
    nativeDeletionAuthorization,
    preserveUnsupportedNativeEdits: true,
    preserveUnsupportedFlattening: true,
    preserveFileAttachments: options.preserveFileAttachments,
    recoverIndependentStages: true,
    ...(nativeAuthorizationWarning ? { nativeAuthorizationWarning } : {}),
    ...(customBookmarks.length > 0 ? { customBookmarks } : {}),
    ...(formFieldValues ? { formFieldValues, flattenFormFields: true } : {}),
  });
  assertCurrent();
  warnings.push(...(base.recoveryWarnings ?? []),
    ...(base.deferredNativeEdits ?? []).map(edit => `Page ${edit.pageNumber}, ${edit.type} (${edit.annotationId}): original appearance retained; pending edit stays open. ${edit.reason}`),
    ...(base.retainedNativeAnnotations ?? []).map(edit => `Page ${edit.pageNumber}, ${edit.subtype} (${edit.annotationId}): annotation and review family remain editable. ${edit.reason}`),
    ...(base.writerExportWarnings ?? []).map(edit => `Page ${edit.pageNumber}, callout ${edit.elementId}: ${edit.fallback}. ${edit.reason}`));
  let bytes = base.bytes;
  if (writer && writer.elements.some(element => !element.hidden)) {
    try {
      if (base.pageCount !== session.pageCount) throw new Error('Page count changed before rendering Writer');
      bytes = await exportCurrentWriterPdf({ snapshot: writer, pdfBytes: base.bytes });
    } catch (cause) {
      warnings.push('Writer rendering incomplete; editable Writer content remains open: ' + String(cause));
    }
  }
  assertCurrent();
  return { bytes, ...(warnings.length ? { warnings } : {}) };
}

export async function performEditablePdfSave(
  owner: DocumentMutationOwner,
  addToast: AddToastFn,
  confirmedTarget?: FileSystemFileHandle,
  delivery: 'save' | 'download-editable' = 'save',
): Promise<boolean> {
  if (!isDocumentMutationOwnerCurrent(owner) || !owner.session.workingBytes || !owner.session.fileName) return false;
  const sessionActions = useSessionStore.getState();
  let stage: EditableSaveStage = 'preflight';
  // Keep the last coherent captured PDF even if the active document changes
  // or a later export stage fails. Never apply it to a different session.
  let recoveryBytes = owner.session.workingBytes;
  let recoveryIncludesComposition = false;

  try {
    assertDocumentMutationOwner(owner);
    await flushWriterEditorForSave();
    assertDocumentMutationOwner(owner);
    sessionActions.beginSaveOperation(delivery === 'download-editable'
      ? 'Preparing an editable PDF copy…' : 'Saving editable annotations and document content…');
    return await enqueueDocumentOperation(async () => {
      assertDocumentMutationOwner(owner);
      const session = useSessionStore.getState();
      if (!session.workingBytes || !session.documentKey || !session.fileName) {
        throw new Error('No working PDF is loaded');
      }
      const assertSaveTargetCurrent = () => {
        if (delivery === 'save' && !confirmedTarget && useSessionStore.getState().saveHandle !== owner.session.saveHandle) {
          throw new Error('Cannot safely save: the destination changed while Save was pending. Click Save again.');
        }
      };
      const recoveryWarnings: string[] = [];
      const initialTargetChanged = delivery === 'save' && !confirmedTarget && session.saveHandle !== owner.session.saveHandle;
      if (initialTargetChanged) recoveryWarnings.push('Save destination changed; a separate copy will be delivered.');
      if (session.isEncryptedSource) {
        const name = session.fileName.replace(/\.pdf$/i, '') + '-protected-source-copy.pdf';
        FileAdapter.downloadBytes(session.workingBytes, name);
        const message = 'Protected source copy download started. Encryption was preserved; pending edits were not applied and remain open.';
        sessionActions.recordSaveExportAction({ type: 'DOWNLOAD_PROCESSED_PDF' }, 'success', message);
        useSessionStore.setState({ saveState: { status: 'idle', message } });
        addToast({ type: 'info', title: 'Source copy — pending edits retained', message });
        return false;
      }
      const writerState = useWriterV2Store.getState();
      let writer: ReturnType<typeof captureWriterOutputSnapshot> | null = null;
      let writerRecoveryNeeded = false;
      if (session.writerRecoveryBlocked) recoveryWarnings.push('Embedded Writer data could not be restored; original attachment retained.');
      if (writerState.elements.length || writerState.assetRecords.length) {
        try {
          if (session.writerRecoveryBlocked) throw new Error('Original Writer attachment has not been recovered');
          writer = captureWriterOutputSnapshot('recovery-copy');
          if (writer.blank || writer.fingerprint !== session.documentKey) throw new Error('Writer content belongs to another document');
        } catch (cause) {
          writer = null;
          writerRecoveryNeeded = writerState.currentDocumentFingerprint === session.documentKey;
          recoveryWarnings.push('Writer layer not applied: ' + String(cause));
        }
      }
      const annotationState = useAnnotationStore.getState();
      const currentAnnotations = annotationState.annotations;
      const currentWriterElements = useCalloutStore.getState().elements;
      const acroFormState = useAcroFormStore.getState();
      const formFieldValues =
        acroFormState.documentKey === session.documentKey && acroFormState.dirtyFieldNames.length > 0
          ? acroFormState.getChangedFieldValues()
          : undefined;
      const stillCurrent = () =>
        isDocumentMutationOwnerCurrent(owner)
        && useAnnotationStore.getState().annotations === currentAnnotations
        && useAnnotationStore.getState().nativeDeletionTombstones === annotationState.nativeDeletionTombstones
        && useCalloutStore.getState().elements === currentWriterElements
        && useAcroFormStore.getState().values === acroFormState.values
        && useWriterV2Store.getState().elements === writerState.elements
        && useWriterV2Store.getState().assetRecords === writerState.assetRecords
        && !useWriterV2Store.getState().editingId
        && (!writer || isWriterOutputSnapshotCurrent(writer));
      const assertSnapshotCurrent = () => {
        if (!stillCurrent()) throw new EditableSaveSnapshotChangedError();
      };
      let nativeDeletionAuthorization: Awaited<ReturnType<typeof getVerifiedNativeAuthorization>> | undefined;
      let nativeAuthorizationWarning: string | undefined;
      try { nativeDeletionAuthorization = await getVerifiedNativeAuthorization(); }
      catch (cause) { nativeAuthorizationWarning = String(cause); }
      const customBookmarks = await loadCustomBookmarksForSave(session.documentKey);
      assertSnapshotCurrent();
      stage = 'compose';
      const composed = await composeEditablePdf({
        baseBytes: session.workingBytes,
        annotations: currentAnnotations,
        writerElements: currentWriterElements,
        replaceManagedAnnotations: true,
        nativeDeletionAuthorization,
        preserveUnsupportedNativeEdits: true,
        recoverIndependentStages: true,
        ...(nativeAuthorizationWarning ? { nativeAuthorizationWarning } : {}),
        ...(customBookmarks.length > 0 ? { customBookmarks } : {}),
        ...(formFieldValues ? { formFieldValues } : {}),
      });
      let bytes = composed.bytes;
      if (composed.pageCount === session.pageCount && bytes.byteLength) {
        recoveryBytes = bytes;
        recoveryIncludesComposition = true;
      }
      recoveryWarnings.push(...(composed.recoveryWarnings ?? []));
      for (const warning of composed.writerExportWarnings ?? []) {
        recoveryWarnings.push(`Page ${warning.pageNumber}, callout ${warning.elementId}: ${warning.fallback === 'skipped' ? 'not applied; edit remains open' : 'raster fallback used'}. ${warning.reason}`);
      }
      if (writer) {
        stage = 'writer';
        assertSnapshotCurrent();
        const key = composed.documentKey;
        try {
          if (composed.pageCount !== session.pageCount) throw new Error('PDF page count changed');
          bytes = (await exportRoundTripWriterPdf({
            pdfBytes: bytes,
            requireIncremental: true,
            documentFingerprint: key,
            documentMeta: writer.documentMeta ? { ...writer.documentMeta, documentFingerprint: key } : null,
            elements: writer.elements.map(element => ({ ...element, documentFingerprint: key })),
            assets: writer.assets.map(asset => ({ ...asset, documentFingerprint: key })),
          })).bytes;
        } catch (error) {
          bytes = composed.bytes;
          writerRecoveryNeeded = true;
          recoveryWarnings.push('Editable Writer layer not applied: ' + String(error));
        }
        if (composed.pageCount === session.pageCount && bytes.byteLength) recoveryBytes = bytes;
        if (bytes.byteLength > FileAdapter.MAX_PDF_SIZE_BYTES) {
          recoveryWarnings.push('Output exceeds the current PDF reopening size limit.');
        }
      }
      assertSnapshotCurrent();
      stage = 'recovery';
      try {
        // Never replace a recovery sidecar with a partial or foreign hydration.
        if (!nativeAuthorizationWarning) await saveAnnotations(session.documentKey, currentAnnotations, {
          nativeDeletionTombstones: annotationState.nativeDeletionTombstones,
        });
      } catch (cause) {
        recoveryWarnings.push('Local annotation recovery storage unavailable; edits remain open: ' + String(cause));
      }
      if (nativeAuthorizationWarning || composed.deferredNativeEdits?.length || recoveryWarnings.length) {
        try {
          await writeAnnotationRecoveryDraft(session.documentKey, {
            annotations: currentAnnotations, nativeSourceKeys: null,
            nativeDeletionTombstones: annotationState.nativeDeletionTombstones,
          }, Boolean(nativeAuthorizationWarning));
          recoveryWarnings.push('Annotation recovery draft retained locally for this PDF revision.');
        } catch (cause) {
          recoveryWarnings.push('Independent recovery storage unavailable; annotation edits remain open: ' + String(cause));
        }
      }
      if (writerRecoveryNeeded && writerState.currentDocumentFingerprint === session.documentKey) {
        try {
          const project = await exportPdfHubWriterProject({
            originalPdfBytes: session.workingBytes, documentFingerprint: session.documentKey,
            documentMeta: writerState.documentMeta, elements: writerState.elements, assets: writerState.assetRecords,
          });
          assertSnapshotCurrent();
          FileAdapter.downloadBytes(project.bytes, session.fileName.replace(/\.pdf$/i, '') + '-writer-recovery.zip', 'application/zip');
          recoveryWarnings.push('Separate editable Writer recovery ZIP download started.');
        } catch (cause) {
          recoveryWarnings.push('Writer recovery ZIP unavailable; Writer edits remain open: ' + String(cause));
        }
      }
      assertSnapshotCurrent();
      stage = 'delivery';
      if (composed.deferredNativeEdits?.length || recoveryWarnings.length) {
        if (composed.pageCount !== session.pageCount) {
          throw new Error('Cannot safely save: the editable copy has a different page count.');
        }
        const outputName = session.fileName.replace(/\.pdf$/i, '') + '-editable-with-warnings.pdf';
        const details = [...recoveryWarnings, ...(composed.deferredNativeEdits ?? []).map((edit) =>
          `Page ${edit.pageNumber}, ${edit.type} (${edit.annotationId}): original retained; pending edit remains open. ${edit.reason}`)].join('\n');
        const message = `Download started for ${outputName}. The original file was not overwritten. Unresolved edits remain open:\n${details}`;
        warn('session', 'Editable PDF recovery copy prepared', { warningCount: new Set([...recoveryWarnings, ...(composed.deferredNativeEdits ?? []).map(edit => edit.reason)]).size, warnings: details });
        FileAdapter.downloadBytes(bytes, outputName);
        useSessionStore.setState({ isDirty: true, saveState: { status: 'idle', completedAt: Date.now(), message } });
        sessionActions.recordSaveExportAction({ type: 'DOWNLOAD_PROCESSED_PDF' }, 'success', message);
        addToast({ type: 'info', title: 'Saved with warning', message, duration: 20000 });
        return false; // No in-place save and no clean-state transition.
      }
      let nextHandle: FileSystemFileHandle | null = null;
      let outputName = session.fileName;
      if (delivery === 'download-editable') {
        outputName = session.fileName.replace(/\.pdf$/i, '') + '-editable.pdf';
        FileAdapter.downloadBytes(bytes, outputName);
      } else {
        try {
          const savedFingerprint = await FileAdapter.hashBytes(bytes);
          assertSnapshotCurrent();
          assertSaveTargetCurrent();
          if (session.saveHandle && (!confirmedTarget || confirmedTarget === session.saveHandle)) {
            nextHandle = await FileAdapter.savePdfBytes(bytes, session.fileName, session.saveHandle, {
              expectedFingerprint: session.saveFileFingerprint,
              assertSnapshotCurrent: () => {
                assertSnapshotCurrent();
                assertSaveTargetCurrent();
              },
            });
          } else {
            nextHandle = await FileAdapter.savePdfBytes(bytes, session.fileName, confirmedTarget ?? null);
          }
          if (nextHandle && isDocumentMutationOwnerCurrent(owner)) {
            sessionActions.setSaveHandle(nextHandle, savedFingerprint);
          }
        } catch (err) {
          if (!isDocumentMutationOwnerCurrent(owner)) throw err;
          if (err instanceof DOMException && err.name === 'AbortError') {
            const message = 'Save cancelled. No download started.';
            useSessionStore.setState({ saveState: { status: 'idle', message } });
            addToast({ type: 'info', title: 'Save Cancelled', message });
            return false;
          }
          assertSnapshotCurrent();
          const fallbackName = session.fileName.replace(/\.pdf$/i, '') + '-editable-recovery.pdf';
          FileAdapter.downloadBytes(bytes, fallbackName);
          const reason = err instanceof PdfDiskWriteError ? diskWriteFailure[err.stage] : String(err);
          const message = `${reason} Separate download started for ${fallbackName}; receipt cannot be verified. Edits remain open.`;
          useSessionStore.setState({ saveState: { status: 'idle', completedAt: Date.now(), message } });
          sessionActions.recordSaveExportAction({ type: 'DOWNLOAD_PROCESSED_PDF' }, 'success', message);
          addToast({ type: 'info', title: 'Save recovered as download', message, duration: 20000 });
          return false;
        }
      }
      if (!isDocumentMutationOwnerCurrent(owner)) return false;
      if (!nextHandle) {
        const message = `Download started for ${outputName}; browser file receipt cannot be verified. Edits remain unsaved.`;
        useSessionStore.setState({
          saveState: { status: 'idle', completedAt: Date.now(), message },
        });
        sessionActions.recordSaveExportAction({ type: 'DOWNLOAD_PROCESSED_PDF' }, 'success', message);
        addToast({ type: 'info', title: 'Download Started — Save Not Confirmed', message });
        return false;
      }
      const unchanged = stillCurrent();
      if (unchanged) {
        useSessionStore.setState({ isDirty: false, isDocumentDirty: false, isReviewDirty: false, isSessionDirty: false });
        if (useAcroFormStore.getState().documentKey === session.documentKey) {
          useAcroFormStore.getState().markSaved();
        }
      }
      const message = unchanged ? `Saved ${session.fileName}` : `Saved ${session.fileName}; newer changes remain unsaved`;
      sessionActions.completeSaveOperation(message);
      sessionActions.recordSaveExportAction({ type: 'SAVE_WORKING_DOCUMENT' }, 'success', message);
      addToast({ type: 'success', title: 'Saved Successfully', message });
      return unchanged;
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof DOMException && err.name === 'AbortError') {
      if (isDocumentMutationOwnerCurrent(owner)) {
        useSessionStore.setState({ saveState: { status: 'idle', message: 'Save cancelled. No download started.' } });
        addToast({ type: 'info', title: 'Save Cancelled', message: 'Save cancelled. No download started.' });
      }
      return false;
    }
    // If the owner changed, leave its own existing history untouched. Do not
    // auto-download content on behalf of a different current document.
    if (!isDocumentMutationOwnerCurrent(owner)) return false;
    // A real, separately reopenable output remains eligible for recovery.
    // A superseded snapshot is not this Save's result; retry on current edits.
    try {
      const recoverable = !(err instanceof EditableSaveSnapshotChangedError)
        && await isReopenableRecoveryPdf(recoveryBytes, owner.session.pageCount);
      if (!isDocumentMutationOwnerCurrent(owner)) return false;
      if (recoverable) {
        const outputName = owner.session.fileName.replace(/\.pdf$/i, '') + '-editable-recovery.pdf';
        FileAdapter.downloadBytes(recoveryBytes, outputName);
        const detail = 'Download started for ' + outputName + '. ' +
          (recoveryIncludesComposition ? 'Last completed PDF composition retained.' : 'Captured working PDF retained; pending overlay edits may not be included.') +
          ' The original file was not overwritten by this recovery. ' + message;
        if (isDocumentMutationOwnerCurrent(owner)) {
          useSessionStore.setState({ isDirty: true, saveState: { status: 'idle', completedAt: Date.now(), message: detail } });
          sessionActions.recordSaveExportAction({ type: 'DOWNLOAD_PROCESSED_PDF' }, 'success', detail);
        }
        addToast({ type: 'info', title: 'Save recovered as download', message: detail, duration: 20000 });
        return false;
      }
    } catch (deliveryError) {
      logError('session', 'Recovery PDF delivery failed', { error: String(deliveryError), stage });
    }
    if (!isDocumentMutationOwnerCurrent(owner)) return false;
    const detail = err instanceof PdfDiskWriteError
      ? `${diskWriteFailure[err.stage]} Edits remain unsaved. Check the destination or use Download editable copy.`
      : message.startsWith('NATIVE_RICH_TEXT_EDIT_UNSUPPORTED:')
        ? 'An imported rich-text annotation could not be preserved. No PDF was written. Your edits are still open.'
        : message.startsWith('Cannot safely ') || message.startsWith('Cannot render native') || message.startsWith('Cannot fit the annotation text')
          ? message
          : editableSaveFailure[stage];
    logError('session', 'Failed to save PDF', {
      stage, ...(err instanceof PdfDiskWriteError ? { diskStage: err.stage } : {}),
      error: message, fileName: owner.session.fileName,
    });
    sessionActions.failSaveOperation(detail);
    sessionActions.recordSaveExportAction({ type: 'SAVE_WORKING_DOCUMENT' }, 'failure', detail);
    addToast({
      type: 'error',
      title: delivery === 'download-editable' ? 'Editable Download Failed' : 'Save Failed',
      message: detail,
    });
    return false;
  }
}

/** User-invoked portable recovery data. It is deliberately not an authority
 * token: importing native changes still requires the matching source PDF. */
export async function downloadCurrentAnnotationRecovery(addToast: AddToastFn): Promise<void> {
  const owner = captureDocumentMutationOwner();
  const key = owner.session.documentKey;
  if (!key || !owner.session.fileName) return;
  try {
    const state = useAnnotationStore.getState();
    const journalStore=owner.session.historyJournalStoreId?resolveRecoveryHistoryStore(owner.session.historyJournalStoreId):null;
    const journalId=owner.session.historyJournalId;
    const unavailable=(cause:unknown)=>({records:[],warnings:[String(cause)]});
    const liveHistory=useHistoryStore.getState();
    const [working, disputed, allDisputed,writerRecovery,historyRecovery,primaryHistory] = await Promise.all([
      readAnnotationRecoveryDraft(key), readAnnotationRecoveryDraft(key, 'disputed'),
      readDisputedAnnotationRecoveryDrafts(key).catch(cause => {
        addToast({type:'info',title:'Some recovery records unavailable',message:String(cause)+'. Downloading available records; local originals retained.'});
        return [];
      }),
      writerRecoveryStorage.list?.(key).catch(unavailable)??Promise.resolve({records:[],warnings:[]}),
      journalId&&journalStore?.listRecoveryDrafts?journalStore.listRecoveryDrafts(journalId).catch(unavailable):Promise.resolve({records:[],warnings:[]}),
      journalId&&journalStore?journalStore.load(journalId).catch(()=>null):Promise.resolve(null),
    ]);
    const ids=nativeResourceIds(state.annotations);
    const include=(annotations:typeof state.annotations)=>{for(const id of nativeResourceIds(annotations))ids.add(id);};
    for(const draft of [working,disputed,...allDisputed])if(draft)include(draft.annotations);
    for(const tx of [...liveHistory.undoStack,...liveHistory.redoStack]){include(tx.before.annotations);include(tx.after.annotations);}
    for(const manifest of [...(primaryHistory?[primaryHistory]:[]),...historyRecovery.records.flatMap(record=>[record.value.baseline,record.value.latest])]){
      for(const id of journalNativeResourceIds(manifest))ids.add(id);
    }
    const nativeResources=await exportNativeResources(ids);
    assertDocumentMutationOwner(owner);
    const latest = useAnnotationStore.getState();
    if(latest.annotations!==state.annotations||latest.nativeDeletionTombstones!==state.nativeDeletionTombstones)
      throw new Error('Annotation content changed during capture; retry download.');
    const payload = { format: 'docplane-annotation-recovery-v1', documentKey: key,
      fileName: owner.session.fileName, annotations: state.annotations,
      nativeDeletionTombstones: state.nativeDeletionTombstones, working, disputed,
      disputedDrafts: allDisputed.filter(d=>JSON.stringify(d)!==JSON.stringify(disputed)),
      // Diagnostic records only. The annotation importer deliberately ignores
      // these fields; they are not native edit/deletion authorization.
      writerRecovery,historyRecovery,nativeResources };
    FileAdapter.downloadBytes(new TextEncoder().encode(JSON.stringify(payload)),
      owner.session.fileName.replace(/\.pdf$/i, '') + '-annotation-recovery.json', 'application/json');
    addToast({ type: 'info', title: 'Recovery data download started', message: 'Keep this data with the matching original PDF. Available Writer and history recovery records and '+nativeResources.records.length+' native resource capsule(s) are included. '+(nativeResources.warnings.length?nativeResources.warnings.length+' resource(s) could not be included; local originals retained. ':'')+'The active document and original file are unchanged.' });
  } catch (cause) {
    addToast({ type: 'error', title: 'Recovery data download unavailable', message: String(cause) + '. Edits remain open.' });
  }
}

export async function importCurrentAnnotationRecovery(file: File, addToast: AddToastFn): Promise<void> {
  const owner = captureDocumentMutationOwner();
  const key = owner.session.documentKey;
  if (!key) return;
  try {
    const payload: unknown = JSON.parse(await file.text());
    assertDocumentMutationOwner(owner);
    const current = useAnnotationStore.getState();
    const plan = planAnnotationRecoveryImport(payload, {
      documentKey: key, pageCount: owner.session.pageCount, current: current.annotations,
    });
    const expected=nativeResourceIds(current.annotations);
    for(const transaction of [...useHistoryStore.getState().undoStack,...useHistoryStore.getState().redoStack]){
      for(const id of nativeResourceIds(transaction.before.annotations))expected.add(id);
      for(const id of nativeResourceIds(transaction.after.annotations))expected.add(id);
    }
    const resources=await restoreNativeResources((payload as {nativeResources?:unknown}).nativeResources,expected);
    assertDocumentMutationOwner(owner);
    const applied = plan.additions.length
      ? await current.addManyAnnotations(plan.additions, 'Import annotation recovery data') : false;
    assertDocumentMutationOwner(owner);
    const restored = new Set(useAnnotationStore.getState().annotations.map(item => item.id));
    const count = applied ? plan.additions.filter(item => restored.has(item.id)).length : 0;
    const message = count + ' editable objects restored. ' + plan.unchanged + ' existing or duplicate records skipped. '
      + (plan.additions.length - count ? 'Some objects remain in the recovery file; retry after the current document finishes loading. ' : '')
      + plan.warnings.join(' ')
      +(resources.restored?' '+resources.restored+' existing native resource reference(s) restored.':'')
      +(resources.sessionOnly?' '+resources.sessionOnly+' resource(s) retained for this session only.':'')
      +(resources.warnings.length?' '+resources.warnings.length+' resource(s) remain unresolved.':'');
    warn('annotation', 'Portable recovery import', { restored: count, unresolved: plan.unresolved, nativeCopies: plan.nativeCopies });
    addToast({ type: 'info', title: 'Recovery import', message, duration: 15000 });
  } catch (cause) {
    addToast({ type: 'info', title: 'Recovery data retained', message: String(cause) + ' The recovery file and active document remain available.' });
  }
}
