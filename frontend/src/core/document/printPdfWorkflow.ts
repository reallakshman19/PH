import { useAnnotationStore } from '@/core/annotations/store';
import { buildCurrentFlattenedPdf } from '@/core/document/fileSaveWorkflow';
import { downloadBlob } from '@/core/document/download';
import { info } from '@/core/logger/service';
import { useAcroFormStore } from '@/core/pdf-forms/store';
import { useSessionStore } from '@/core/session/store';
import { useCalloutStore } from '@/core/callout/store';
import { safeDownloadBaseName } from '@/core/writer-v2/export/downloadWriterFile';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';

type PrintablePdf = { bytes: Uint8Array; fileName: string };
export type PreparedPrintPdf = { blob: Blob; fileName: string };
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

export async function resolveDefaultPrintablePdfBytes(): Promise<PrintablePdf | null> {
  const writer = useWriterV2Store.getState();
  if (writer.documentMeta?.mode === 'blankDocument') {
    const { bytes } = await buildCurrentFlattenedPdf();
    const title = writer.documentMeta.title?.trim() || 'Untitled Document';
    return { bytes, fileName: /\.pdf$/i.test(title) ? title : `${title}.pdf` };
  }

  const session = useSessionStore.getState();
  if (!session.workingBytes) return null;

  const fileName = session.fileName || 'document.pdf';
  const annotations = useAnnotationStore.getState();
  const form = useAcroFormStore.getState();
  const dirtyForm = form.documentKey === session.documentKey && form.dirtyFieldNames.length > 0;
  const pendingAuthoring = writer.elements.some(element => !element.hidden)
    || Boolean(writer.editingId)
    || useCalloutStore.getState().elements.length > 0
    || dirtyForm
    || annotations.nativeDeletionTombstones.length > 0;
  const nativeReady = Boolean(session.documentKey)
    && annotations.hydratedDocumentKey === session.documentKey
    && annotations.nativeIntegrity.documentKey === session.documentKey
    && annotations.nativeIntegrity.status === 'COMPLETE';

  // When nothing needs composing, keep the original page boxes, fonts, and
  // vector streams. Never use this shortcut to silently drop pending edits.
  if (pendingAuthoring || (!session.isEncryptedSource && nativeReady && annotations.annotations.length > 0)) {
    const { bytes } = await buildCurrentFlattenedPdf();
    return { bytes, fileName };
  }
  if (session.isReviewDirty && !nativeReady) {
    throw new Error('PDF annotations are not ready for printing. Wait for them to load, then retry.');
  }
  return { bytes: session.workingBytes, fileName };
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
        return (deps.resolvePrintablePdfBytes ?? resolveDefaultPrintablePdfBytes)();
      }),
    ]);
    signal.throwIfAborted();
    if (!target) throw new Error('Open a PDF or start a blank document before printing.');
    return {
      fileName: `${safeDownloadBaseName(target.fileName)}-print.pdf`,
      blob: new Blob([Uint8Array.from(target.bytes)], { type: 'application/pdf' }),
    };
  } finally {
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
