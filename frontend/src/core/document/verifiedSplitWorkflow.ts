import { FileAdapter } from '@/adapters/file/FileAdapter';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { useAnnotationStore } from '@/core/annotations/store';
import { useCalloutStore } from '@/core/callout/store';
import { commandBus } from '@/core/commands/bus';
import { materializePdfCommand, type PdfCommandSource } from '@/core/commands/types';
import { composeEditablePdf } from '@/core/document/commitPipeline';
import type { AddToastFn } from '@/core/document/fileSaveWorkflow';
import { getVerifiedNativeAuthorization } from '@/core/document/nativeSaveAuthorization';
import { createSplitPagesZipBundle } from '@/core/pdf-mutation/pdfSplitBundle';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { assertDocumentMutationOwner, captureDocumentMutationOwner } from '@/core/session/mutationOwner';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { isOperationCancelledError, throwIfAborted } from '@/core/cancellation/operationCancellation';

export interface VerifiedSplitInput {
  pageIndices: number[];
  outputFileName: string;
  packageAsZip?: boolean;
  source: PdfCommandSource;
  signal?: AbortSignal;
  assertIntent?: () => void;
}

export type VerifiedSplitOutcome = { status: 'saved' | 'cancelled' | 'blocked'; message: string };

let splitInProgress = false;

/** Manual and Macro Split share this move-to-file transaction. Extract is non-mutating. */
export async function runVerifiedSplit(input: VerifiedSplitInput, addToast: AddToastFn): Promise<VerifiedSplitOutcome> {
  const finish = (status: VerifiedSplitOutcome['status'], type: 'info' | 'error' | 'success', title: string, message: string): VerifiedSplitOutcome => {
    addToast({ type, title, message });
    return { status, message };
  };
  if (splitInProgress) {
    return finish('blocked', 'info', 'Split Already Running', 'Wait for the current Split to finish.');
  }
  const owner = captureDocumentMutationOwner();
  const { workingBytes, documentKey, pageCount, saveHandle } = owner.session;
  const pages = [...new Set(input.pageIndices)].sort((a, b) => a - b);
  if (!workingBytes || !documentKey || pages.length === 0 || pages.length >= pageCount ||
      pages.some((index) => !Number.isInteger(index) || index < 0 || index >= pageCount)) {
    return finish('blocked', 'error', 'Split Not Completed', 'Choose valid pages and leave at least one page in the document.');
  }
  if (owner.session.isEncryptedSource) {
    return finish('blocked', 'error', 'Split Not Completed', 'No pages removed. Split cannot safely rewrite this password-protected PDF.');
  }
  if (!window.isSecureContext || !window.showSaveFilePicker) {
    return finish('blocked', 'info', 'Split Needs a Verifiable Save',
      'No pages removed. Use Extract to save a copy, verify it, then delete the selected pages separately.');
  }
  const initialAnnotations = useAnnotationStore.getState();
  const writerElements = useCalloutStore.getState().elements;
  const overlay = useWriterV2Store.getState();
  const assertSource = () => {
    throwIfAborted(input.signal, 'Split');
    input.assertIntent?.();
    assertDocumentMutationOwner(owner);
    const now = useAnnotationStore.getState();
    if (now.annotations !== initialAnnotations.annotations ||
        now.nativeDeletionTombstones !== initialAnnotations.nativeDeletionTombstones ||
        useCalloutStore.getState().elements !== writerElements ||
        useWriterV2Store.getState().elements !== overlay.elements) {
      throw new Error('The document or its markup changed while Split was running. Try again.');
    }
  };

  let verifiedName: string | undefined;
  splitInProgress = true;
  try {
    assertSource();
    // Ask before the first long-running operation so native user activation is still valid.
    let target: FileSystemFileHandle;
    try {
      target = await FileAdapter.pickSaveTarget(input.outputFileName, input.packageAsZip ? 'zip' : 'pdf');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return finish('cancelled', 'info', 'Split Cancelled', 'No pages removed and no download started.');
      }
      throw err;
    }

    assertSource();
    if (saveHandle && await target.isSameEntry(saveHandle)) {
      throw new Error('Choose a new file, not the open source document.');
    }
    if ((await target.getFile()).size !== 0) {
      throw new Error('Choose a new file. Split will not overwrite an existing file.');
    }

    const { PDFDocument, PDFName, PDFArray, PDFDict } = await pdfLib();
    const original = await PDFDocument.load(workingBytes);
    // The page copier cannot carry an interactive document-wide form tree.
    if (original.catalog.has(PDFName.of('AcroForm')) || original.getPages().some((sheet) => {
      const entries = sheet.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      for (let i = 0; entries && i < entries.size(); i++) {
        const entry = entries.lookup(i);
        if (entry instanceof PDFDict && entry.get(PDFName.of('Subtype')) === PDFName.of('Widget')) return true;
      }
      return false;
    })) {
      throw new Error('Split cannot safely preserve the interactive form in this document.');
    }
    if (overlay.elements.length && overlay.documentMeta?.mode !== 'blankDocument') {
      throw new Error('Split cannot safely move Writer overlays. Export a separate PDF first and verify that copy before splitting it.');
    }

    const nativeDeletionAuthorization = await getVerifiedNativeAuthorization();
    assertSource();
    const prepared = await composeEditablePdf({
      baseBytes: workingBytes,
      annotations: initialAnnotations.annotations,
      writerElements,
      replaceManagedAnnotations: true,
      nativeDeletionAuthorization,
    });
    if (prepared.pageCount !== pageCount || prepared.writerExportWarnings.length) {
      throw new Error('The selected pages could not be copied with verified content.');
    }

    let output: Uint8Array;
    if (input.packageAsZip) {
      const zip = await createSplitPagesZipBundle(prepared.bytes, pages, target.name || 'split-output.zip', { rebindAnnotationOwners: true });
      if (zip.fileCount !== pages.length) throw new Error('Split ZIP has the wrong number of pages.');
      output = zip.zipBytes;
    } else {
      output = await PdfEditAdapter.extractPages(prepared.bytes, pages, { rebindAnnotationOwners: true });
      if (await PdfEditAdapter.countPages(output) !== pages.length) {
        throw new Error('Split output has the wrong number of pages.');
      }
    }

    assertSource();
    // Recheck after preparation: it can take time and the destination must still be empty.
    if ((await target.getFile()).size !== 0) {
      throw new Error('The destination is no longer empty. Choose another file.');
    }
    assertSource();
    await FileAdapter.writeHandle(target, output);
    const savedFile = await target.getFile();
    const readback = new Uint8Array(await savedFile.arrayBuffer());
    if (readback.length !== output.length || !readback.every((byte, i) => byte === output[i])) {
      throw new Error('The saved file did not match the prepared copy. Check the destination and try again.');
    }
    verifiedName = savedFile.name || target.name || input.outputFileName;
    assertSource();
    // Normal delete gives us source ownership checks, PageGraph reanchoring, and Undo.
    // Between the last assert and execute() there is no await; the command bus
    // captures the same revision and refuses to execute if it changes in its queue.
    const result = await commandBus.execute({
      workingBytes,
      command: materializePdfCommand({ type: 'DELETE_PAGES', payload: { pageIndices: pages } }, input.source, documentKey),
      signal: input.signal,
    });
    if (result.error?.code === 'CANCELLED') {
      return finish('cancelled', 'info', 'Split Cancelled', `Verified copy saved as ${verifiedName}. No pages removed.`);
    }
    if (!result.success || !result.mutated) {
      throw new Error(result.error?.message ?? result.message);
    }
    return finish('saved', 'success', 'Split Complete',
      `Verified ${verifiedName}, then removed ${pages.length} page(s) from the working copy. Undo restores them.`);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const cancelled = isOperationCancelledError(err);
    return finish(cancelled ? 'cancelled' : 'blocked', cancelled ? 'info' : 'error',
      cancelled ? 'Split Cancelled' : 'Split Not Completed',
      verifiedName
        ? `Verified copy saved as ${verifiedName}. Split did not remove pages. ${reason}`
        : `No pages removed. ${reason}`);
  } finally {
    splitInProgress = false;
  }
}
