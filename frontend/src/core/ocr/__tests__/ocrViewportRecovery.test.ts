import { beforeEach, describe, expect, it } from 'vitest';
import { documentFingerprintFromBytes } from '../../writer-v2/persistence/documentFingerprint';
import { useSessionStore } from '../../session/store';
import { useOcrStore } from '../ocrStore';
import type { PdfRasterizerDocumentLike } from '../pdfPageRasterizer';
import type { OcrDocumentResult } from '../types';
import {
  doesOcrResultNeedViewportRecovery,
  recoverOcrResultViewportsFromPdf,
  recoverStoreOcrViewportsFromMatchingPdf,
} from '../ocrViewportRecovery';

function makeLegacyPdfSpaceResult(
  documentFingerprint: string,
  overrides: Partial<OcrDocumentResult['pages'][number]> = {},
): OcrDocumentResult {
  return {
    documentFingerprint,
    createdAt: '2026-11-28T00:00:00.000Z',
    engineId: 'tesseract-js',
    profileId: 'balanced',
    diagnostics: [],
    pages: [
      {
        status: 'complete',
        pageIndex: 0,
        pageNumber: 1,
        width: 468,
        height: 720,
        geometryProvenance: 'pdf-user-space-v2',
        blocks: [
          {
            id: 'b-footer',
            type: 'paragraph',
            text: 'Footer 103',
            rect: { x: 80, y: 26, width: 120, height: 14 },
          },
          {
            id: 'b-title',
            type: 'heading',
            text: 'Chapter 11',
            rect: { x: 80, y: 568, width: 200, height: 24 },
          },
        ],
        ...overrides,
      },
    ],
  };
}

function mockPdfDocument(width: number, height: number, transform: [number, number, number, number, number, number]): PdfRasterizerDocumentLike {
  return {
    numPages: 1,
    async getPage() {
      return {
        pageNumber: 1,
        getViewport({ scale = 1 }) {
          return {
            width: width * scale,
            height: height * scale,
            transform: [
              transform[0] * scale,
              transform[1] * scale,
              transform[2] * scale,
              transform[3] * scale,
              transform[4] * scale,
              transform[5] * scale,
            ],
          };
        },
        render() {
          return {
            promise: Promise.resolve(),
            cancel: () => undefined,
          };
        },
      };
    },
    async destroy() {
      return undefined;
    },
  };
}

describe('ocrViewportRecovery', () => {
  beforeEach(() => {
    useOcrStore.getState().clearOcr();
    useSessionStore.getState().clearDocument();
  });

  it('detects only pdf-user-space-v2 pages missing valid viewportTransform', () => {
    expect(doesOcrResultNeedViewportRecovery(null)).toBe(false);
    expect(
      doesOcrResultNeedViewportRecovery(
        makeLegacyPdfSpaceResult('doc-1', { geometryProvenance: undefined }),
      ),
    ).toBe(false);
    expect(
      doesOcrResultNeedViewportRecovery(
        makeLegacyPdfSpaceResult('doc-1', { viewportTransform: [1, 0, 0, -1, 0, 720] }),
      ),
    ).toBe(false);
    expect(doesOcrResultNeedViewportRecovery(makeLegacyPdfSpaceResult('doc-1'))).toBe(true);
  });

  it('recovers missing viewportTransform from a matching source PDF without moving block bounds', async () => {
    const legacy = makeLegacyPdfSpaceResult('doc-match');
    const recovered = await recoverOcrResultViewportsFromPdf({
      result: legacy,
      document: mockPdfDocument(468, 720, [1, 0, 0, -1, 0, 720]),
      sourceDocumentFingerprint: 'doc-match',
      expectedPageCount: 1,
    });

    expect(recovered.recoveredPageCount).toBe(1);
    expect(recovered.skippedReason).toBeUndefined();
    expect(recovered.result?.pages[0]?.viewportTransform).toEqual([1, 0, 0, -1, 0, 720]);
    expect(recovered.result?.pages[0]?.blocks).toEqual(legacy.pages[0]?.blocks);
  });

  it('refuses recovery when document fingerprint, SHA-256 bytes, page count, or page dimensions mismatch', async () => {
    const legacy = makeLegacyPdfSpaceResult('sha256:expected');

    const fpMismatch = await recoverOcrResultViewportsFromPdf({
      result: legacy,
      document: mockPdfDocument(468, 720, [1, 0, 0, -1, 0, 720]),
      sourceDocumentFingerprint: 'sha256:other',
    });
    expect(fpMismatch.recoveredPageCount).toBe(0);
    expect(fpMismatch.skippedReason).toBe('document-fingerprint-mismatch');
    expect(fpMismatch.result?.pages[0]?.viewportTransform).toBeUndefined();

    const realBytesA = new Uint8Array([1, 2, 3, 4]);
    const realBytesB = new Uint8Array([9, 8, 7, 6]);
    const digestA = await documentFingerprintFromBytes(realBytesA);
    const shaMismatch = await recoverOcrResultViewportsFromPdf({
      result: makeLegacyPdfSpaceResult(digestA),
      pdfBytes: realBytesB,
      document: mockPdfDocument(468, 720, [1, 0, 0, -1, 0, 720]),
    });
    expect(shaMismatch.recoveredPageCount).toBe(0);
    expect(shaMismatch.skippedReason).toBe('document-fingerprint-mismatch');

    const countMismatch = await recoverOcrResultViewportsFromPdf({
      result: makeLegacyPdfSpaceResult('doc-count'),
      document: mockPdfDocument(468, 720, [1, 0, 0, -1, 0, 720]),
      expectedPageCount: 5,
    });
    expect(countMismatch.recoveredPageCount).toBe(0);
    expect(countMismatch.skippedReason).toBe('page-count-mismatch');

    const dimMismatch = await recoverOcrResultViewportsFromPdf({
      result: makeLegacyPdfSpaceResult('doc-dim'),
      document: mockPdfDocument(800, 900, [1, 0, 0, -1, 0, 900]),
    });
    expect(dimMismatch.recoveredPageCount).toBe(0);
    expect(dimMismatch.skippedReason).toBe('document-fingerprint-mismatch');
  });

  it('updates store when matching PDF is active and refuses when sourceFingerprintMismatch is true', async () => {
    const docKey = 'doc-store-recovery';
    const legacy = makeLegacyPdfSpaceResult(docKey);
    useOcrStore.getState().setOcrResult(legacy);

    const updated = await recoverStoreOcrViewportsFromMatchingPdf({
      expectedDocumentFingerprint: docKey,
      document: mockPdfDocument(468, 720, [1, 0, 0, -1, 0, 720]),
      expectedPageCount: 1,
    });
    expect(updated).toBe(true);
    expect(useOcrStore.getState().result?.pages[0]?.viewportTransform).toEqual([1, 0, 0, -1, 0, 720]);

    // Refuses recovery if restored payload had a fingerprint mismatch flag
    const mismatched = makeLegacyPdfSpaceResult('doc-wrong');
    useOcrStore.getState().hydrateOcrSession({
      documentFingerprint: docKey,
      sourceFingerprintMismatch: true,
      result: { ...mismatched, documentFingerprint: docKey },
    });
    const blocked = await recoverStoreOcrViewportsFromMatchingPdf({
      expectedDocumentFingerprint: docKey,
      document: mockPdfDocument(468, 720, [1, 0, 0, -1, 0, 720]),
      sourceFingerprintMismatch: useOcrStore.getState().sourceFingerprintMismatch,
    });
    expect(blocked).toBe(false);
    expect(useOcrStore.getState().result?.pages[0]?.viewportTransform).toBeUndefined();
  });
});
