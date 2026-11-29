import { documentFingerprintFromBytes } from '../writer-v2/persistence/documentFingerprint';
import { throwIfAborted } from '../cancellation/operationCancellation';
import {
  cloneOcrAffineTransform,
  extractScaleOneViewportTransform,
  isValidOcrAffineTransform,
} from './ocrViewportGeometry';
import {
  loadPdfDocumentForOcrRasterizer,
  type PdfRasterizerDocumentLike,
} from './pdfPageRasterizer';
import type { OcrAffineTransform, OcrDocumentResult, OcrPageResult } from './types';
import { useOcrStore, type OcrStoreState } from './ocrStore';
import { useSessionStore } from '../session/store';

export interface RecoverOcrResultViewportsInput {
  result: OcrDocumentResult | null | undefined;
  pdfBytes?: Uint8Array | null;
  document?: PdfRasterizerDocumentLike | null;
  sourceDocumentFingerprint?: string | null;
  expectedPageCount?: number | null;
  signal?: AbortSignal;
}

export type OcrViewportRecoverySkippedReason =
  | 'no-result'
  | 'no-pages-needing-recovery'
  | 'missing-source-pdf'
  | 'document-fingerprint-mismatch'
  | 'page-count-mismatch'
  | 'pdf-load-failed';

export interface RecoverOcrResultViewportsResult {
  result: OcrDocumentResult | null;
  recoveredPageCount: number;
  skippedReason?: OcrViewportRecoverySkippedReason;
}

function pageNeedsViewportRecovery(page: OcrPageResult): boolean {
  return (
    page.geometryProvenance === 'pdf-user-space-v2'
    && !isValidOcrAffineTransform(page.viewportTransform)
  );
}

export function doesOcrResultNeedViewportRecovery(
  result: OcrDocumentResult | null | undefined,
): boolean {
  return Boolean(result?.pages?.some(pageNeedsViewportRecovery));
}

function pageDimensionsMatchViewport(
  page: OcrPageResult,
  viewportWidth: number,
  viewportHeight: number,
): boolean {
  if (page.pageType === 'mixed') {
    return true;
  }
  if (
    typeof page.width !== 'number'
    || typeof page.height !== 'number'
    || page.width <= 0
    || page.height <= 0
  ) {
    return true;
  }
  const tol = 2.5;
  const same =
    Math.abs(page.width - viewportWidth) <= tol
    && Math.abs(page.height - viewportHeight) <= tol;
  const swapped =
    Math.abs(page.width - viewportHeight) <= tol
    && Math.abs(page.height - viewportWidth) <= tol;
  return same || swapped;
}

/**
 * Recovers missing scale-one PDF.js viewport transforms for restored OCR results
 * with `pdf-user-space-v2` provenance strictly from the matching source PDF.
 * Returns the original result untouched when no source PDF is available or when
 * the candidate PDF does not match the OCR result's document identity/geometry.
 */
export async function recoverOcrResultViewportsFromPdf(
  input: RecoverOcrResultViewportsInput,
): Promise<RecoverOcrResultViewportsResult> {
  const { result } = input;
  if (!result) {
    return { result: null, recoveredPageCount: 0, skippedReason: 'no-result' };
  }

  if (!doesOcrResultNeedViewportRecovery(result)) {
    return {
      result,
      recoveredPageCount: 0,
      skippedReason: 'no-pages-needing-recovery',
    };
  }

  if (
    input.sourceDocumentFingerprint
    && input.sourceDocumentFingerprint !== result.documentFingerprint
  ) {
    return {
      result,
      recoveredPageCount: 0,
      skippedReason: 'document-fingerprint-mismatch',
    };
  }

  const hasBytes = Boolean(input.pdfBytes && input.pdfBytes.byteLength > 0);
  if (!input.document && !hasBytes) {
    return {
      result,
      recoveredPageCount: 0,
      skippedReason: 'missing-source-pdf',
    };
  }

  if (hasBytes && result.documentFingerprint.startsWith('sha256:')) {
    const bytesDigest = await documentFingerprintFromBytes(input.pdfBytes!);
    throwIfAborted(input.signal, 'verify OCR viewport recovery PDF hash');
    const resultHexPrefix = result.documentFingerprint.slice(0, bytesDigest.length);
    if (bytesDigest !== resultHexPrefix) {
      return {
        result,
        recoveredPageCount: 0,
        skippedReason: 'document-fingerprint-mismatch',
      };
    }
  }

  const ownsDocument = !input.document;
  let document: PdfRasterizerDocumentLike;
  try {
    document = input.document ?? (await loadPdfDocumentForOcrRasterizer(input.pdfBytes!));
  } catch {
    return {
      result,
      recoveredPageCount: 0,
      skippedReason: 'pdf-load-failed',
    };
  }

  try {
    throwIfAborted(input.signal, 'inspect PDF for OCR viewport recovery');
    if (
      typeof input.expectedPageCount === 'number'
      && input.expectedPageCount > 0
      && document.numPages !== input.expectedPageCount
    ) {
      return {
        result,
        recoveredPageCount: 0,
        skippedReason: 'page-count-mismatch',
      };
    }

    const recoveredByIndex = new Map<number, OcrAffineTransform>();
    let recoveredPageCount = 0;

    for (let i = 0; i < result.pages.length; i += 1) {
      throwIfAborted(input.signal, 'recover OCR page viewport transform');
      const ocrPage = result.pages[i]!;
      if (!pageNeedsViewportRecovery(ocrPage)) {
        continue;
      }
      const pageIndex = ocrPage.pageIndex ?? (ocrPage.pageNumber - 1);
      if (
        !Number.isInteger(pageIndex)
        || pageIndex < 0
        || pageIndex + 1 > document.numPages
      ) {
        continue;
      }

      const pdfPage = await document.getPage(pageIndex + 1);
      const baseViewport = pdfPage.getViewport({ scale: 1 });
      if (!pageDimensionsMatchViewport(ocrPage, baseViewport.width, baseViewport.height)) {
        return {
          result,
          recoveredPageCount: 0,
          skippedReason: 'document-fingerprint-mismatch',
        };
      }

      const recoveredTransform = extractScaleOneViewportTransform(baseViewport);
      if (recoveredTransform) {
        recoveredByIndex.set(i, recoveredTransform);
        recoveredPageCount += 1;
      }
    }

    if (recoveredPageCount === 0) {
      return { result, recoveredPageCount: 0 };
    }

    const nextResult: OcrDocumentResult = {
      ...result,
      pages: result.pages.map((page, index) => {
        const recovered = cloneOcrAffineTransform(recoveredByIndex.get(index));
        return recovered ? { ...page, viewportTransform: recovered } : page;
      }),
    };

    return {
      result: nextResult,
      recoveredPageCount,
    };
  } finally {
    if (ownsDocument) {
      await document.destroy?.().catch(() => undefined);
    }
  }
}

export interface RecoverStoreOcrViewportsInput {
  expectedDocumentFingerprint: string;
  pdfBytes?: Uint8Array | null;
  document?: PdfRasterizerDocumentLike | null;
  sourceFingerprintMismatch?: boolean;
  expectedPageCount?: number | null;
  store?: Pick<OcrStoreState, 'result' | 'setOcrResult'>;
  signal?: AbortSignal;
}

export async function recoverStoreOcrViewportsFromMatchingPdf(
  input: RecoverStoreOcrViewportsInput,
): Promise<boolean> {
  if (input.sourceFingerprintMismatch) {
    return false;
  }

  const ocrStore = input.store ?? useOcrStore.getState();
  const initialResult = ocrStore.result;
  if (
    !initialResult
    || initialResult.documentFingerprint !== input.expectedDocumentFingerprint
    || !doesOcrResultNeedViewportRecovery(initialResult)
  ) {
    return false;
  }

  const recovery = await recoverOcrResultViewportsFromPdf({
    result: initialResult,
    pdfBytes: input.pdfBytes,
    document: input.document,
    sourceDocumentFingerprint: input.expectedDocumentFingerprint,
    expectedPageCount: input.expectedPageCount,
    signal: input.signal,
  });

  if (recovery.recoveredPageCount === 0 || !recovery.result) {
    return false;
  }

  const currentOcrStore = input.store ?? useOcrStore.getState();
  if (currentOcrStore.result !== initialResult) {
    return false;
  }

  const sessionDocKey = useSessionStore.getState().documentKey;
  if (sessionDocKey && sessionDocKey !== input.expectedDocumentFingerprint) {
    return false;
  }

  currentOcrStore.setOcrResult(recovery.result);
  return true;
}
