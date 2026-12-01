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

export interface VerifiedSplitInput {
  pageIndices: number[];
  outputFileName: string;
  packageAsZip?: boolean;
  source: PdfCommandSource;
}

let splitInProgress = false;

/** Split is the only interactive move-to-file path. Extract is non-mutating. */
export async function runVerifiedSplit(input: VerifiedSplitInput, addToast: AddToastFn): Promise<void> {
  if (splitInProgress) {
    addToast({ type: 'info', title: 'Split Already Running', message: 'Wait for the current Split to finish.' });
    return;
  }
  const owner = captureDocumentMutationOwner();
  const { workingBytes, documentKey, pageCount, saveHandle } = owner.session;
  const pages = [...new Set(input.pageIndices)].sort((a, b) => a - b);
  if (!workingBytes || !documentKey || pages.length === 0 || pages.length >= pageCount ||
      pages.some((index) => !Number.isInteger(index) || index < 0 || index >= pageCount)) {
    addToast({ type: 'error', title: 'Split Not Completed', message: 'Choose valid pages and leave at least one page in the document.' });
    return;
  }
  if (owner.session.isEncryptedSource) {
    addToast({ type: 'error', title: 'Split Not Completed', message: 'No pages removed. Split cannot safely rewrite this password-protected PDF.' });
    return;
  }
  if (!window.isSecureContext || !window.showSaveFilePicker) {
    addToast({
      type: 'info', title: 'Split Needs a Verifiable Save',
      message: 'No pages removed. Use Extract to save a copy, verify it, then delete the selected pages separately.',
    });
    return;
  }
  const initialAnnotations = useAnnotationStore.getState();
  const writerElements = useCalloutStore.getState().elements;
  const overlay = useWriterV2Store.getState();
  const assertSource = () => {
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
    // Ask before the first long-running operation so native user activation is still valid.
    let target: FileSystemFileHandle;
    try {
      target = await FileAdapter.pickSaveTarget(input.outputFileName, input.packageAsZip ? 'zip' : 'pdf');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        addToast({ type: 'info', title: 'Split Cancelled', message: 'No pages removed and no download started.' });
        return;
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
    });
    if (!result.success || !result.mutated) {
      throw new Error(result.error?.message ?? result.message);
    }
    addToast({
      type: 'success', title: 'Split Complete',
      message: `Verified ${verifiedName}, then removed ${pages.length} page(s) from the working copy. Undo restores them.`,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    addToast({
      type: 'error', title: 'Split Not Completed',
      message: verifiedName
        ? `Verified copy saved as ${verifiedName}. Split did not remove pages. ${reason}`
        : `No pages removed. ${reason}`,
    });
  } finally {
    splitInProgress = false;
  }
}
