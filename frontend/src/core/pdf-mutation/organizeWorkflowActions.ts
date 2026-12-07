import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import {
  inspectAdmittedDonorPdfs,
  type AdmittedDonorPdf,
} from '@/core/admission/donorPdf';
import { isOperationCancelledError } from '@/core/cancellation/operationCancellation';
import { commandBus } from '@/core/commands/bus';
import {
  materializePdfCommand,
  type PdfCommandSource,
} from '@/core/commands/types';
import { initialMacroPageLineage, type MacroPageLineageEntry } from '@/core/macro/pageLineage';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent } from '@/core/session/mutationOwner';
import type { Toast } from '@/core/toast/store';
import {
  applyBatesNumbering,
  type BatesNumberingOptions,
} from './pdfBatesNumbering';
import {
  collatePdfDocumentsWithPlan,
  type CollationMode,
} from './pdfCollation';
import {
  calculateContentBoundingBoxFromRgba,
  type CropMarginOptions,
  type DetectedBoundingBox,
} from './pdfMarginCropping';
import {
  normalizePdfPageDimensions,
  type NormalizeOptions,
} from './pdfNormalization';

export type AddOrganizeToastFn = (toast: Omit<Toast, 'id'>) => void;

export type OrganizeQuickAction = 'bates' | 'crop' | 'normalize' | 'collate';

let pendingOrganizeAction: OrganizeQuickAction | null = null;

export function queuePendingOrganizeAction(action: OrganizeQuickAction): void {
  pendingOrganizeAction = action;
}

export function peekPendingOrganizeAction(): OrganizeQuickAction | null {
  return pendingOrganizeAction;
}

export function consumePendingOrganizeAction(): OrganizeQuickAction | null {
  const next = pendingOrganizeAction;
  pendingOrganizeAction = null;
  return next;
}

async function commitWorkingCopyBytes(input: {
  workingBytes: Uint8Array;
  documentKey: string;
  binaryResourceId: string;
  nextBytes: Uint8Array;
  nextPageCount: number;
  pageLineage: MacroPageLineageEntry[];
  reason: string;
  sourceTag: PdfCommandSource;
  signal?: AbortSignal;
}) {
  return commandBus.execute({
    workingBytes: input.workingBytes,
    command: materializePdfCommand(
      {
        type: 'APPLY_WORKING_COPY',
        payload: {
          binaryResourceId: input.binaryResourceId,
          nextPageCount: input.nextPageCount,
          reason: input.reason,
          pageLineage: input.pageLineage,
        },
      },
      input.sourceTag,
      input.documentKey,
    ),
    resources: {
      binaries: {
        [input.binaryResourceId]: input.nextBytes,
      },
    },
    ...(input.signal ? { signal: input.signal } : {}),
  });
}

export async function executeNormalizePageDimensions(input: {
  workingBytes: Uint8Array;
  documentKey: string;
  pageCount: number;
  options: NormalizeOptions;
  addToast: AddOrganizeToastFn;
  sourceTag?: PdfCommandSource;
}): Promise<boolean> {
  try {
    if (input.options.strategy !== 'fit') {
      const { signal, ...options } = input.options;
      const result = await commandBus.execute({
        workingBytes: input.workingBytes,
        command: materializePdfCommand({ type: 'RESIZE_PAGES', payload: { ...options, strategy: input.options.strategy } }, input.sourceTag ?? 'toolbar', input.documentKey),
        ...(signal ? { signal } : {}),
      });
      if (result.outcome === 'recovered' || result.error?.code === 'CANCELLED') return false;
      input.addToast({ type: result.success ? (result.mutated ? 'success' : 'info') : 'error',
        title: result.success ? (result.mutated ? 'Page Size Updated' : 'No page size changes') : 'Resize Failed', message: result.error?.message ?? result.message });
      return result.success;
    }
    const result = await normalizePdfPageDimensions(input.workingBytes, input.options);
    const cmdResult = await commitWorkingCopyBytes({
      workingBytes: input.workingBytes,
      documentKey: input.documentKey,
      binaryResourceId: 'binary:normalized',
      nextBytes: result.normalizedBytes,
      nextPageCount: input.pageCount,
      pageLineage: initialMacroPageLineage(input.pageCount),
      reason: `Normalize page dimensions (${input.options.preset})`,
      sourceTag: input.sourceTag ?? 'toolbar',
    });

    if (!cmdResult.success) {
      if (cmdResult.error?.code === 'CANCELLED') return false;
      input.addToast({
        type: 'error',
        title: 'Normalization Failed',
        message: cmdResult.error?.message ?? cmdResult.message,
      });
      return false;
    }

    input.addToast({
      type: 'success',
      title: 'Normalization Complete',
      message: `Normalized ${result.modifiedPageCount} page(s) to ${input.options.preset}.`,
    });
    return true;
  } catch (err) {
    input.addToast({
      type: 'error',
      title: 'Normalization Failed',
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export async function executeBatesNumbering(input: {
  workingBytes: Uint8Array;
  documentKey: string;
  pageCount: number;
  options: BatesNumberingOptions;
  addToast: AddOrganizeToastFn;
  sourceTag?: PdfCommandSource;
}): Promise<boolean> {
  try {
    const result = await applyBatesNumbering(input.workingBytes, input.options);
    const cmdResult = await commitWorkingCopyBytes({
      workingBytes: input.workingBytes,
      documentKey: input.documentKey,
      binaryResourceId: 'binary:bates',
      nextBytes: result.modifiedBytes,
      nextPageCount: input.pageCount,
      pageLineage: initialMacroPageLineage(input.pageCount),
      reason: `Bates numbering (${result.sampleFirstStamp})`,
      sourceTag: input.sourceTag ?? 'toolbar',
    });

    if (!cmdResult.success) {
      if (cmdResult.error?.code === 'CANCELLED') return false;
      input.addToast({
        type: 'error',
        title: 'Bates Numbering Failed',
        message: cmdResult.error?.message ?? cmdResult.message,
      });
      return false;
    }

    input.addToast({
      type: 'success',
      title: 'Bates Numbering Complete',
      message: `Stamped ${result.stampedPageCount} page(s) (e.g. ${result.sampleFirstStamp}).`,
    });
    return true;
  } catch (err) {
    input.addToast({
      type: 'error',
      title: 'Bates Numbering Error',
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export async function executeCropPdfMargins(input: {
  workingBytes: Uint8Array;
  documentKey: string;
  pageCount: number;
  options: CropMarginOptions;
  addToast: AddOrganizeToastFn;
  sourceTag?: PdfCommandSource;
}): Promise<boolean> {
  try {
    const owner = captureDocumentMutationOwner();
    if (owner.session.workingBytes !== input.workingBytes || owner.session.documentKey !== input.documentKey) return false;
    let detectedBoxes: Record<number, DetectedBoundingBox> | undefined;

    if (input.options.mode === 'auto') {
      try {
        const lease = await PdfRendererAdapter.acquireDocument(input.workingBytes);
        try {
          detectedBoxes = {};
          const indices =
            input.options.pageIndices
            ?? Array.from({ length: input.pageCount }, (_, i) => i);
          for (const idx of indices) {
            try {
              const pageProxy = await lease.doc.getPage(idx + 1);
              const originalViewport = pageProxy.getViewport({ scale: 1 });
              const scale = Math.min(1, 1600 / Math.max(originalViewport.width, originalViewport.height));
              const viewport = pageProxy.getViewport({ scale });
              const canvas = document.createElement('canvas');
              await PdfRendererAdapter.renderPage(pageProxy, canvas, viewport).completed;
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx && canvas.width > 0 && canvas.height > 0) {
                const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const cropOffset = pageProxy.view
                  ? { x: pageProxy.view[0], y: pageProxy.view[1] }
                  : { x: 0, y: 0 };
                detectedBoxes[idx] = calculateContentBoundingBoxFromRgba(
                  imgData.data,
                  canvas.width,
                  canvas.height,
                  pageProxy.view[2] - pageProxy.view[0],
                  pageProxy.view[3] - pageProxy.view[1],
                  (input.options.autoPaddingPt ?? 14) / pageProxy.userUnit,
                  pageProxy.rotate ?? 0,
                  cropOffset,
                );
              }
              canvas.width = 0;
              canvas.height = 0;
            } catch {
              // Failed detection leaves this page unchanged.
            }
          }
        } finally {
          await lease.release();
        }
      } catch {
        // If the source cannot render, there is no defensible automatic trim.
      }
    }

    if (!isDocumentMutationOwnerCurrent(owner)) {
      input.addToast({ type: 'info', title: 'Document changed', message: 'Open Crop pages again to review the current page boundaries.' });
      return false;
    }
    const { signal, ...options } = input.options;
    const cmdResult = await commandBus.execute({
      workingBytes: input.workingBytes,
      command: materializePdfCommand({ type: 'CROP_PAGES', payload: { ...options, ...(detectedBoxes ? { detectedBoxes } : {}) } },
        input.sourceTag ?? 'toolbar', input.documentKey),
      ...(signal ? { signal } : {}),
    });
    if (cmdResult.outcome === 'recovered') return false;

    if (!cmdResult.success) {
      if (cmdResult.error?.code === 'CANCELLED') return false;
      input.addToast({
        type: 'error',
        title: 'Crop Margins Failed',
        message: cmdResult.error?.message ?? cmdResult.message,
      });
      return false;
    }

    input.addToast({
      type: cmdResult.mutated ? 'success' : 'info',
      title: cmdResult.mutated ? 'Crop Margins Complete' : 'No crop changes',
      message: cmdResult.message,
    });
    return true;
  } catch (err) {
    input.addToast({
      type: 'error',
      title: 'Crop Margins Error',
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export async function executeCollateWithDonor(input: {
  workingBytes: Uint8Array;
  documentKey: string;
  donor: AdmittedDonorPdf;
  donorDocumentKey: string;
  config: {
    mode: CollationMode;
    donorPageIndices?: number[];
  };
  signal?: AbortSignal;
  addToast: AddOrganizeToastFn;
  sourceTag?: PdfCommandSource;
}): Promise<boolean> {
  try {
    const resolved = inspectAdmittedDonorPdfs(
      'INSERT_PAGES',
      [input.donor],
      input.donorDocumentKey,
    );
    const { bytes, plan } = await collatePdfDocumentsWithPlan(
      input.workingBytes,
      resolved[0]!.bytes,
      {
        mode: input.config.mode,
        donorPageIndices: input.config.donorPageIndices,
        signal: input.signal,
      },
    );
    const modeLabel = input.config.mode === 'reverse-duplex' ? 'Reverse Duplex' : 'Forward';
    const cmdResult = await commitWorkingCopyBytes({
      workingBytes: input.workingBytes,
      documentKey: input.documentKey,
      binaryResourceId: 'binary:collated',
      nextBytes: bytes,
      nextPageCount: plan.totalPageCount,
      pageLineage: plan.sequence.map((item, index) => item.source === 'primary' ? {
        sourceIndex: item.sourcePageIndex,
        instanceId: `source-${item.sourcePageIndex}`,
      } : {
        sourceIndex: null,
        instanceId: `donor-${index}`,
      }),
      reason: `Collate with ${input.donor.fileName} (${modeLabel})`,
      sourceTag: input.sourceTag ?? 'toolbar',
      signal: input.signal,
    });

    if (!cmdResult.success) {
      if (cmdResult.error?.code === 'CANCELLED') return false;
      input.addToast({
        type: 'error',
        title: 'Collation Failed',
        message: cmdResult.error?.message ?? cmdResult.message,
      });
      return false;
    }

    input.addToast({
      type: 'success',
      title: 'Collation Complete',
      message: `Collated with ${input.donor.fileName} (${modeLabel}). Total pages: ${plan.totalPageCount}.`,
    });
    return true;
  } catch (err) {
    if (!isOperationCancelledError(err)) {
      input.addToast({
        type: 'error',
        title: 'Collation Failed',
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return false;
  }
}
