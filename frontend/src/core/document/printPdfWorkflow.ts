import { useAnnotationStore } from '@/core/annotations/store';
import { buildCurrentFlattenedPdf } from '@/core/document/fileSaveWorkflow';
import { downloadBlob } from '@/core/document/download';
import { info } from '@/core/logger/service';
import { prepareAcroFormPublication, useAcroFormStore } from '@/core/pdf-forms/store';
import { useSessionStore } from '@/core/session/store';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { useCalloutStore } from '@/core/callout/store';
import { safeDownloadBaseName } from '@/core/writer-v2/export/downloadWriterFile';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';

type PrintablePdf = { bytes: Uint8Array; fileName: string; warnings?: string[] };
export type PreparedPrintPdf = { blob: Blob; fileName: string; warnings?: string[] };
export const PRINT_PREPARATION_TIMEOUT_MS = 60_000;

interface PrintPreparationDeps {
  resolvePrintablePdfBytes?: () => Promise<PrintablePdf | null>;
  timeoutMs?: number;
}

interface PrintPresentationDeps {
  openPdfWindow?: () => Window | null;
  showPdfInWindow?: (viewer: Window, pdf: Blob, fileName: string) => void;
}

export function hasPrintableDocument(): boolean {
  return useWriterV2Store.getState().documentMeta?.mode === 'blankDocument'
    || Boolean(useSessionStore.getState().workingBytes);
}

export class PrintAnnotationRecoveryError extends Error {}

function pendingOutput() {
  const session = useSessionStore.getState();
  const writer = useWriterV2Store.getState();
  const annotations = useAnnotationStore.getState();
  const form = useAcroFormStore.getState();
  return writer.elements.some(element => !element.hidden)
    || Boolean(writer.editingId)
    || useCalloutStore.getState().elements.length > 0
    || (form.documentKey === session.documentKey && Object.keys(form.getPublicationFieldValues()).length > 0)
    || annotations.nativeDeletionTombstones.length > 0
    || annotations.annotations.some(annotation => !annotation.data.nativeSourceRef
      || Boolean(annotation.data.nativeEditProvenance || annotation.data.nativeCopySource));
}

export async function resolveDefaultPrintablePdfBytes(signal?: AbortSignal): Promise<PrintablePdf | null> {
  const writer = useWriterV2Store.getState();
  if (writer.documentMeta?.mode === 'blankDocument') {
    const { bytes } = await buildCurrentFlattenedPdf();
    const title = writer.documentMeta.title?.trim() || 'Untitled Document';
    return { bytes, fileName: /\.pdf$/i.test(title) ? title : `${title}.pdf` };
  }

  const owner = captureDocumentMutationOwner();
  const session = owner.session;
  if (!session.workingBytes) return null;

  const fileName = session.fileName || 'document.pdf';
  signal?.throwIfAborted();
  if (!session.isEncryptedSource) await prepareAcroFormPublication(owner);
  signal?.throwIfAborted();
  if (!isDocumentMutationOwnerCurrent(owner)) throw new Error('The document changed during print preparation.');
  const annotations = useAnnotationStore.getState();
  const nativeReady = Boolean(session.documentKey)
    && annotations.hydratedDocumentKey === session.documentKey
    && annotations.nativeIntegrity.documentKey === session.documentKey
    && annotations.nativeIntegrity.status === 'COMPLETE';
  const pendingAuthoring = pendingOutput() || session.isReviewDirty;
  if (!pendingAuthoring && !session.writerRecoveryBlocked && (session.isEncryptedSource
    || (nativeReady && annotations.annotations.length === 0))) {
    return { bytes: session.workingBytes, fileName };
  }
  if (session.isEncryptedSource) return { bytes: session.workingBytes, fileName,
    warnings: ['Protected source only; pending edits were not applied.'] };
  try {
    const result = await buildCurrentFlattenedPdf();
    signal?.throwIfAborted();
    if (!isDocumentMutationOwnerCurrent(owner)) throw new Error('The document changed during print preparation.');
    return { ...result, fileName };
  } catch (cause) {
    signal?.throwIfAborted();
    if (!isDocumentMutationOwnerCurrent(owner)) throw cause;
    return { bytes: session.workingBytes, fileName,
      warnings: ['Print composition unavailable; original source only. Pending edits remain open. ' + String(cause)] };
  }
}

export function prepareSourceOnlyPrintPdf(owner: DocumentMutationOwner): PreparedPrintPdf | null {
  if (!isDocumentMutationOwnerCurrent(owner) || !owner.session.workingBytes) return null;
  return {
    blob: new Blob([Uint8Array.from(owner.session.workingBytes)], { type: 'application/pdf' }),
    fileName: `${safeDownloadBaseName(owner.session.fileName || 'document.pdf')}-without-unsaved-markup.pdf`,
  };
}

export function openDefaultPrintPdfWindow(): Window | null {
  if (navigator.pdfViewerEnabled === false) return null;
  // Only open after composition, synchronously in the preview-button click.
  const viewer = window.open('about:blank', '_blank');
  if (!viewer) return null;
  try {
    viewer.opener = null;
    viewer.document.title = 'PDF print preview';
    return viewer;
  } catch {
    viewer.close();
    return null;
  }
}

export function showDefaultPrintPdfInWindow(viewer: Window, pdf: Blob, fileName: string): void {
  const url = URL.createObjectURL(pdf);
  try {
    // If a browser setting downloads the PDF instead of navigating, the
    // original companion tab has an explicit named copy available.
    const doc = viewer.document;
    doc.title = fileName;
    const heading = doc.createElement('p');
    heading.textContent = 'Use the PDF viewer’s Print button. If the PDF does not open, download it and print from a PDF reader.';
    const download = doc.createElement('a');
    download.href = url;
    download.download = fileName;
    download.textContent = 'Download print PDF';
    doc.body.replaceChildren(heading, download);
    viewer.location.replace(url);
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }

  // Native PDF viewers may load lazily; keep the Blob URL while the preview
  // is open instead of revoking it after a fixed timeout.
  const timer = window.setInterval(() => {
    if (viewer.closed) {
      window.clearInterval(timer);
      URL.revokeObjectURL(url);
    }
  }, 5000);
}

export async function preparePrintPdf(signal: AbortSignal, deps: PrintPreparationDeps = {}): Promise<PreparedPrintPdf> {
  signal.throwIfAborted();
  const preparation = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    const interrupted = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      timeout = setTimeout(() => reject(new Error('Preparing the print PDF took too long. Close this dialog and try again. Your edits are still open.')), deps.timeoutMs ?? PRINT_PREPARATION_TIMEOUT_MS);
    });
    const target = await Promise.race([
      interrupted,
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return deps.resolvePrintablePdfBytes?.() ?? resolveDefaultPrintablePdfBytes(preparation.signal);
      }),
    ]);
    signal.throwIfAborted();
    if (!target) throw new Error('Open a PDF or start a blank document before printing.');
    return {
      fileName: `${safeDownloadBaseName(target.fileName)}-print${target.warnings?.length ? '-with-warnings' : ''}.pdf`,
      ...(target.warnings?.length ? { warnings: target.warnings } : {}),
      blob: new Blob([Uint8Array.from(target.bytes)], { type: 'application/pdf' }),
    };
  } finally {
    preparation.abort();
    clearTimeout(timeout);
    if (cancel) signal.removeEventListener('abort', cancel);
  }
}

export function openPreparedPrintPdf(prepared: PreparedPrintPdf, deps: PrintPresentationDeps = {}): boolean {
  let viewer: Window | null = null;
  try {
    viewer = (deps.openPdfWindow ?? openDefaultPrintPdfWindow)();
    if (!viewer) return false;
    (deps.showPdfInWindow ?? showDefaultPrintPdfInWindow)(viewer, prepared.blob, prepared.fileName);
    info('session', 'Opened composed PDF for printing', { fileName: prepared.fileName, byteLength: prepared.blob.size });
    return true;
  } catch {
    viewer?.close();
    return false;
  }
}

export function downloadPreparedPrintPdf(prepared: PreparedPrintPdf): void {
  downloadBlob(prepared.blob, prepared.fileName);
}
