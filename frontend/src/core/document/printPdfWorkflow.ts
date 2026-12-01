import { useAnnotationStore } from '@/core/annotations/store';
import { buildCurrentFlattenedPdf } from '@/core/document/fileSaveWorkflow';
import { downloadBlob } from '@/core/document/download';
import { error as logError, info } from '@/core/logger/service';
import { useAcroFormStore } from '@/core/pdf-forms/store';
import { useSessionStore } from '@/core/session/store';
import type { Toast } from '@/core/toast/store';
import { useCalloutStore } from '@/core/callout/store';
import { safeDownloadBaseName } from '@/core/writer-v2/export/downloadWriterFile';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';

export type AddPrintToastFn = (toast: Omit<Toast, 'id'>) => void;
type PrintablePdf = { bytes: Uint8Array; fileName: string };

export interface PrintWorkflowDeps {
  resolvePrintablePdfBytes?: () => Promise<PrintablePdf | null>;
  openPdfWindow?: () => Window | null;
  showPdfInWindow?: (viewer: Window, pdf: Blob, fileName: string) => void;
  downloadPdf?: (pdf: Blob, fileName: string) => void;
}

function hasPrintableDocument(): boolean {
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
  // Do this synchronously in the user's click or keyboard handler, before
  // any PDF composition, so the browser sees the original user gesture.
  const viewer = window.open('about:blank', '_blank');
  if (!viewer) return null;
  try {
    viewer.opener = null;
    viewer.document.title = 'Preparing PDF to print';
    viewer.document.body.textContent = 'Preparing a PDF with the current edits…';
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

let preparingPrint = false;

export async function printCurrentDocument(
  addToast: AddPrintToastFn,
  deps: PrintWorkflowDeps = {},
): Promise<boolean> {
  if (preparingPrint) return false;
  const resolveBytes = deps.resolvePrintablePdfBytes ?? resolveDefaultPrintablePdfBytes;
  if (!deps.resolvePrintablePdfBytes && !hasPrintableDocument()) {
    addToast({ type: 'info', title: 'No Document Open', message: 'Open a PDF or start a blank document before printing.' });
    return false;
  }

  preparingPrint = true;
  let viewer: Window | null = null;
  try {
    try { viewer = (deps.openPdfWindow ?? openDefaultPrintPdfWindow)(); } catch { /* Try the PDF download fallback. */ }
    const target = await resolveBytes();
    // Closing the preparation tab cancels this print; never start a surprise download.
    if (viewer?.closed) return false;
    if (!target) {
      viewer?.close();
      addToast({ type: 'info', title: 'No Document Open', message: 'Open a PDF or start a blank document before printing.' });
      return false;
    }
    const fileName = `${safeDownloadBaseName(target.fileName)}-print.pdf`;
    const blob = new Blob([Uint8Array.from(target.bytes)], { type: 'application/pdf' });
    if (viewer) {
      try {
        (deps.showPdfInWindow ?? showDefaultPrintPdfInWindow)(viewer, blob, fileName);
        info('session', 'Opened composed PDF for printing', { fileName, byteLength: blob.size });
        return true;
      } catch {
        viewer.close();
        viewer = null;
      }
    }
    (deps.downloadPdf ?? downloadBlob)(blob, fileName);
    addToast({
      type: 'info',
      title: 'Print PDF prepared',
      message: 'The browser could not open a print preview. Open the downloaded PDF and print from your PDF viewer.',
    });
    return true;
  } catch (err) {
    if (viewer?.closed) return false;
    viewer?.close();
    const message = err instanceof Error ? err.message : String(err);
    logError('session', 'Failed to prepare PDF for printing', { error: message });
    addToast({ type: 'error', title: 'Print Failed', message: message || 'Unable to prepare this document for printing.' });
    return false;
  } finally {
    preparingPrint = false;
  }
}
