/**
 * High-level orchestrator for non-destructive PDF/A archival export.
 *
 * Composes current annotations + Writer V1/V2 content (with subsetted archival
 * fonts), offloads PDF/A remediation + internal preflight to the Export Worker when
 * Web Workers are available, and records structured telemetry.
 */

import { log, warn } from '@/core/logger/service';
import { buildCurrentFlattenedPdf } from '@/core/document/fileSaveWorkflow';
import { captureDocumentMutationOwner, assertDocumentMutationOwner } from '@/core/session/mutationOwner';
import {
  createDefaultExportWorkerClient,
  type ExportWorkerClient,
} from '@/core/export/exportWorkerClient';
import { composeArchivalSourcePdf, type ArchivalSourceBuildResult } from './composeArchivalSource';
import { exportPdfA } from './pdfaExporter';
import type {
  ExportPdfAResult,
  PdfARemediationOptions,
} from './types';

export interface ExportCurrentPdfAInput {
  options: PdfARemediationOptions;
  /** Optional explicit bytes for testing or headless invocations. */
  pdfBytes?: Uint8Array;
  fileName?: string;
  signal?: AbortSignal;
  useWorker?: boolean;
  workerClient?: Pick<ExportWorkerClient, 'exportPdfA'>;
}

export async function exportCurrentPdfA(
  input: ExportCurrentPdfAInput,
): Promise<ExportPdfAResult> {
  const startedAt = Date.now();
  const source: ArchivalSourceBuildResult = input.pdfBytes
    ? { bytes: input.pdfBytes, fileName: input.fileName || 'document.pdf' }
    : await composeArchivalSourcePdf(input.options);

  const workerPayload = {
    pdfBytes: source.bytes,
    options: input.options,
    fileName: source.fileName,
  };

  const shouldUseWorker = input.useWorker ?? typeof Worker !== 'undefined';

  const result = shouldUseWorker
    ? await runExportPdfAViaWorker(workerPayload, input.workerClient, input.signal)
    : await exportPdfA(workerPayload, { signal: input.signal });

  // Distinguish fidelity warnings from the independent archival-conformance
  // checks. An export can be structurally valid while retaining original art
  // rather than a pending appearance edit.
  if (source.deferredNativeEdits?.length) {
    result.internalPreflightReport.remainingWarnings.push(...source.deferredNativeEdits.map(edit => ({
      id: 'native-edit-deferred-' + edit.pageNumber + '-' + edit.annotationId,
      category: 'annotations' as const, severity: 'warning' as const, autoFixable: false,
      title: 'Original annotation appearance retained',
      detail: `${edit.type} (${edit.annotationId}): ${edit.reason}. Pending edit remains in the open document.`,
      pages: [edit.pageNumber],
    })));
  }
  const elapsedMs = Date.now() - startedAt;
  if (result.internalPreflightReport.internalChecksPassed) {
    log('pdfa', 'PDF/A candidate: internal checks passed; independent validation required', {
      targetConformance: result.internalPreflightReport.targetConformance,
      pageCount: result.pageCount,
      elapsedMs,
      remediationCount: result.internalPreflightReport.remediationsApplied.length,
    });
  } else {
    warn('pdfa', 'PDF/A candidate: internal check findings remain; independent validation required', {
      targetConformance: result.internalPreflightReport.targetConformance,
      blockers: result.internalPreflightReport.remainingBlockers.length,
      warnings: result.internalPreflightReport.remainingWarnings.length,
    });
  }

  return result;
}

async function runExportPdfAViaWorker(
  payload: {
    pdfBytes: Uint8Array;
    options: PdfARemediationOptions;
    fileName?: string;
  },
  injectedClient: Pick<ExportWorkerClient, 'exportPdfA'> | undefined,
  signal?: AbortSignal,
): Promise<ExportPdfAResult> {
  if (injectedClient) {
    return injectedClient.exportPdfA(payload, { signal });
  }

  const client = createDefaultExportWorkerClient();
  try {
    return await client.exportPdfA(payload, { signal });
  } finally {
    client.dispose();
  }
}

export type RecoverablePdfAExport =
  | { kind: 'candidate'; result: ExportPdfAResult }
  | { kind: 'ordinary-pdf'; bytes: Uint8Array; warnings: string[] };

/** Do not ship bytes carrying a newly generated PDF/A identifier if our own
 * checks still find blockers. Export a separate ordinary copy instead. */
export async function exportCurrentPdfAWithRecovery(input: ExportCurrentPdfAInput): Promise<RecoverablePdfAExport> {
  const owner = captureDocumentMutationOwner();
  const warnings: string[] = [];
  try {
    const result = await exportCurrentPdfA(input);
    input.signal?.throwIfAborted();
    assertDocumentMutationOwner(owner);
    if (!result.internalPreflightReport.remainingBlockers.length) return { kind: 'candidate', result };
    warnings.push(...result.internalPreflightReport.remainingBlockers.map(check => check.detail));
  } catch (cause) {
    input.signal?.throwIfAborted();
    assertDocumentMutationOwner(owner);
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    warnings.push(String(cause));
  }
  if (input.pdfBytes) return { kind: 'ordinary-pdf', bytes: input.pdfBytes, warnings };
  try {
    const copy = await buildCurrentFlattenedPdf({ preserveFileAttachments: true });
    input.signal?.throwIfAborted();
    assertDocumentMutationOwner(owner);
    return { kind: 'ordinary-pdf', bytes: copy.bytes, warnings: [...warnings, ...(copy.warnings ?? [])] };
  } catch (cause) {
    input.signal?.throwIfAborted();
    assertDocumentMutationOwner(owner);
    if (!owner.session.workingBytes) throw cause;
    return { kind: 'ordinary-pdf', bytes: owner.session.workingBytes,
      warnings: [...warnings, 'Original source only; pending edits remain open: ' + String(cause)] };
  }
}
