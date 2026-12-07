import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { flattenWriterElementsIntoDocument } from './flattenedPdfExport';
import {
  captureIncrementalPdfBaseline,
  serializeIncrementalPdfUpdate,
} from '@/core/pdf/incrementalPdfUpdate';
import { exportPdfHubWriterProject } from './projectZip';
import type { WriterDocumentMetaV2, WriterElementV2 } from '../types';
import type { WriterAssetRecordV2 } from '../persistence/indexedDbWriterStore';

/**
 * Name of the embedded attachment that carries the editable Writer project
 * (the same ZIP payload produced by {@link exportPdfHubWriterProject}) inside a
 * flattened, universally-viewable PDF. This is the "Option C" round-trip:
 * the saved file is a normal `.pdf` everywhere, but DocPlane can re-open it and
 * restore a fully editable overlay.
 */
export const ROUND_TRIP_ATTACHMENT_NAME = 'pdfhub-project.pdfhub.zip';

export interface ExportRoundTripWriterPdfInput {
  /** Source (un-flattened) PDF bytes — the editable original. */
  pdfBytes: Uint8Array;
  elements: WriterElementV2[];
  assets?: WriterAssetRecordV2[];
  documentFingerprint: string;
  documentMeta?: WriterDocumentMetaV2 | null;
  requireIncremental?: boolean;
  ocrProject?:import('./projectZip').ExportPdfHubProjectInput['ocrProject'];
  engineering?:import('./projectZip').ExportPdfHubProjectInput['engineering'];
  engineeringV3?:import('./projectZip').ExportPdfHubProjectInput['engineeringV3'];
}

export interface ExportRoundTripWriterPdfResult {
  bytes: Uint8Array;
  elementCount: number;
  assetCount: number;
  warnings?:string[];
}

/**
 * Produce a single `.pdf` that:
 *  1. shows the overlay flattened into the page content (opens anywhere), and
 *  2. embeds the editable project source as a PDF file attachment so DocPlane
 *     can restore the live, editable overlay on re-open.
 *
 * The overlay and attachment are written as an incremental update: the
 * source PDF bytes stay an exact prefix of the output, and the embedded
 * project references that prefix instead of storing a second copy of the
 * original. File size therefore grows only by the overlay and project data.
 * Sources that cannot be appended to (e.g. encrypted) fall back to a full
 * rewrite with the original packaged inside the project.
 */
export async function exportRoundTripWriterPdf(
  input: ExportRoundTripWriterPdfInput,
): Promise<ExportRoundTripWriterPdfResult> {
  const lib = await pdfLib();
  const doc = await lib.PDFDocument.load(input.pdfBytes, { updateMetadata: false });
  // Engineering archive codecs require a self-contained original.pdf member.
  const baseline = input.engineering||input.engineeringV3?null:captureIncrementalPdfBaseline(doc, lib, input.pdfBytes);
  if (input.requireIncremental && !baseline) {
    throw new Error('Cannot safely save: the PDF cannot carry a verified editable Writer revision. Save the Writer project separately.');
  }

  // 1. Flatten the overlay into a universally-viewable PDF appearance.
  const flattened=await flattenWriterElementsIntoDocument(doc, {
    elements: input.elements,
    assets: input.assets,
  });

  // 2. Serialize the editable project (elements + assets, and the original
  //    PDF only when it cannot be recovered from the output prefix).
  const project = await exportPdfHubWriterProject({
    originalPdfBytes: input.pdfBytes,
    originalPdfPlacement: baseline ? 'host-pdf-prefix' : 'member',
    documentFingerprint: input.documentFingerprint,
    documentMeta: input.documentMeta,
    elements: input.elements,
    assets: input.assets,
    ocrProject:input.ocrProject,engineering:input.engineering,engineeringV3:input.engineeringV3,
  });
  if(project.v3RecoveryCompanion)await doc.attach(project.v3RecoveryCompanion.bytes,project.v3RecoveryCompanion.fileName,{mimeType:project.v3RecoveryCompanion.mimeType,description:'Full Canvas V3 recovery companion'});

  // 3. Attach the editable project inside the flattened PDF.
  const now = new Date();
  await doc.attach(project.bytes, ROUND_TRIP_ATTACHMENT_NAME, {
    mimeType: 'application/zip',
    description: 'DocPlane editable Writer overlay source',
    creationDate: now,
    modificationDate: now,
  });

  const bytes = baseline
    ? (await serializeIncrementalPdfUpdate(doc, lib, baseline)).bytes
    : await doc.save();

  return {
    bytes,
    elementCount: input.elements.length,
    assetCount: input.assets?.length ?? 0,
    warnings:[...new Set([...(flattened.warnings??[]),...(project.compatibilityWarnings??[])])],
  };
}
