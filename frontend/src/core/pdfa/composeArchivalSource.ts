/**
 * Non-destructive archival source composer.
 *
 * Builds an intermediate flattened PDF incorporating committed annotations,
 * legacy Writer elements, and Writer V2 overlay elements using subset-embedded
 * archival TTF fonts — while never mutating the active working session or
 * clearing editable annotations (`Docs/SAVE_SEMANTICS.md`).
 */

import { prepareAcroFormPublication } from '@/core/pdf-forms/store';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { composeCommittedPdf, composeEditablePdf } from '@/core/document/commitPipeline';
import { capturePublicationState, isPublicationStateCurrent, loadPublicationBookmarks } from '@/core/document/publicationState';
import { composePublicationMetadata } from '@/core/document/composePublicationMetadata';
import { captureDocumentMutationOwner, assertDocumentMutationOwner } from '@/core/session/mutationOwner';
import { flushWriterEditorForSave } from '@/core/writer-v2/editor/flushWriterEditor';
import { normalizeWriterPageAnchors } from '@/core/writer-v2/writerPageAnchor';
import type { DeferredNativeAnnotationEdit } from '@/core/pdf-annotations/nativeAnnotationWriter';
import { getVerifiedNativeAuthorization } from '@/core/document/nativeSaveAuthorization';
import { createBlankDocumentPdfBytes } from '@/core/writer-v2/export/exportCurrentWriterPdf';
import { flattenWriterElementsIntoDocument } from '@/core/writer-v2/export/flattenedPdfExport';
import { runPdfAPreflight } from './pdfaPreflight';
import type { PdfARemediationOptions } from './types';

export interface ArchivalSourceBuildResult {
  bytes: Uint8Array;
  fileName: string;
  deferredNativeEdits?: DeferredNativeAnnotationEdit[];
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1];
  if (!base64) {
    throw new Error('Failed to encode rasterized page canvas for PDF/A-1b flattening.');
  }
  const bin = globalThis.atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/**
 * Renders every page onto an opaque white RGB canvas and wraps into a clean
 * JPEG-based PDF so `PDF/A-1b` alpha transparency restrictions are eliminated
 * only when the user explicitly opts into page rasterization.
 */
async function rasterizePagesOpaqueForPdfA1b(sourceBytes: Uint8Array): Promise<Uint8Array> {
  if (typeof document === 'undefined') {
    throw new Error('Opaque PDF/A-1b page rasterization requires a browser canvas context.');
  }

  const { PdfRendererAdapter } = await import('@/adapters/pdf-renderer/PdfRendererAdapter');
  const lib = await pdfLib();

  const srcDoc = await lib.PDFDocument.load(sourceBytes, {
    throwOnInvalidObject: false,
    updateMetadata: false,
  });
  const lease = await PdfRendererAdapter.acquireDocument(sourceBytes);

  try {
    const outDoc = await lib.PDFDocument.create();
    const pageCount = lease.doc.numPages;

    for (let index = 0; index < pageCount; index += 1) {
      const pageNum = index + 1;
      const srcPage = srcDoc.getPage(index);
      const { width, height } = srcPage.getSize();
      const scale = 2.0; // 144 DPI crisp archival raster fallback

      const pdfJsPage = await lease.doc.getPage(pageNum);
      const viewport = pdfJsPage.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new Error('Unable to acquire 2D canvas context for opaque PDF/A-1b rasterization.');
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await PdfRendererAdapter.renderPage(pdfJsPage, canvas, viewport).completed;
      const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.92);
      const jpegBytes = dataUrlToBytes(jpegDataUrl);
      const embeddedJpg = await outDoc.embedJpg(jpegBytes);
      const outPage = outDoc.addPage([width, height]);
      outPage.drawImage(embeddedJpg, {
        x: 0,
        y: 0,
        width,
        height,
      });
    }

    return outDoc.save({ useObjectStreams: false });
  } finally {
    await lease.release();
  }
}

/**
 * Prepares the current open PDF + overlays into an archival-ready intermediate
 * PDF buffer without altering live session stores.
 */
export async function composeArchivalSourcePdf(
  options: Pick<
    PdfARemediationOptions,
    'targetConformance' | 'flattenAnnotations' | 'rasterizeTransparentPagesFor1b'
  >,
): Promise<ArchivalSourceBuildResult> {
  const owner = captureDocumentMutationOwner();
  await flushWriterEditorForSave();
  assertDocumentMutationOwner(owner);
  await prepareAcroFormPublication(owner);
  assertDocumentMutationOwner(owner);
  const snapshot = capturePublicationState(owner);
  const { writer: writerV2, annotations: annotationsState, legacyElements, formFieldValues } = snapshot;
  const session = owner.session;
  const assertCurrent = () => {
    if (!isPublicationStateCurrent(snapshot)) throw new Error('The document changed during archival source composition.');
  };

  let deferredNativeEdits: DeferredNativeAnnotationEdit[] | undefined;
  let workingBytes: Uint8Array | null = session.workingBytes
    ? new Uint8Array(session.workingBytes)
    : null;

  if (!workingBytes && writerV2.documentMeta?.mode === 'blankDocument') {
    workingBytes = await createBlankDocumentPdfBytes(writerV2.documentMeta);
  }

  if (!workingBytes) {
    throw new Error('No working PDF is loaded for archival export.');
  }

  if (session.workingBytes && session.documentKey) {
    const customBookmarks = await loadPublicationBookmarks(session.documentKey);
    assertCurrent();
    const canAuthorizeNative =
      annotationsState.hydratedDocumentKey === session.documentKey &&
      annotationsState.nativeIntegrity.documentKey === session.documentKey &&
      annotationsState.nativeIntegrity.status === 'COMPLETE';

    if (canAuthorizeNative) {
      const auth = await getVerifiedNativeAuthorization();
      assertCurrent();
      const compose = options.flattenAnnotations ? composeCommittedPdf : composeEditablePdf;
      const committed = await compose({
        baseBytes: workingBytes,
        annotations: annotationsState.annotations,
        writerElements: legacyElements,
        formFieldValues,
        customBookmarks,
        replaceManagedAnnotations: true,
        nativeDeletionAuthorization: auth,
        preserveUnsupportedNativeEdits: true,
      });
      assertCurrent();
      deferredNativeEdits = committed.deferredNativeEdits;
      workingBytes = new Uint8Array(committed.bytes);
    } else if (session.isReviewDirty || annotationsState.nativeDeletionTombstones.length
      || legacyElements.length || annotationsState.annotations.some(item =>
        !item.data.nativeSourceRef || item.data.nativeEditProvenance || item.data.nativeCopySource)) {
      // Do not silently omit pending markup from a labelled archival candidate.
      // The user-facing recovery exporter delivers an ordinary PDF instead.
      throw new Error('Pending native annotation recovery is incomplete; preparing a separate ordinary PDF.');
    } else {
      // No pending native objects need authorization. Forms and outlines still
      // belong to this captured revision and must not disappear from archival output.
      const metadata = await composePublicationMetadata(workingBytes, {
        formFieldValues, customBookmarks,
        flattenFormFields: Boolean(options.flattenAnnotations && formFieldValues),
      });
      if (metadata) workingBytes = metadata.bytes;
      assertCurrent();
    }
  }

  const visibleV2 = (session.workingBytes
    ? normalizeWriterPageAnchors(writerV2.elements, session.pageGraph)
    : writerV2.elements).filter((el) => !el.hidden);
  if (visibleV2.length > 0) {
    const lib = await pdfLib();
    const doc = await lib.PDFDocument.load(workingBytes, {
      throwOnInvalidObject: false,
      updateMetadata: false,
    });
    await flattenWriterElementsIntoDocument(doc, {
      elements: visibleV2,
      assets: writerV2.assetRecords,
      archivalFontMode: true,
    });
    workingBytes = new Uint8Array(await doc.save({ useObjectStreams: false }));
  }

  if (
    options.targetConformance === 'PDFA_1B' &&
    options.rasterizeTransparentPagesFor1b
  ) {
    const report = await runPdfAPreflight(workingBytes, 'PDFA_1B');
    if (report.hasEmbeddedFilePayload) {
      throw new Error('PDF/A-1b rasterization would discard embedded files. Choose another target or start from a separate PDF without attachments.');
    }
    workingBytes = await rasterizePagesOpaqueForPdfA1b(workingBytes);
  }

  assertCurrent();
  return {
    bytes: workingBytes,
    fileName: session.fileName || 'document.pdf',
    ...(deferredNativeEdits?.length ? { deferredNativeEdits } : {}),
  };
}
