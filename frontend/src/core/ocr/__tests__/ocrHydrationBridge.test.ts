import { beforeEach, describe, expect, it } from 'vitest';
import type { WriterElementV2 } from '../../writer-v2/types';
import { getOcrProfile } from '../ocrProfiles';
import { mockOcrEngine } from '../engines/mockOcrEngine';
import { createOcrCorrection } from '../ocrCorrections';
import { createOcrRegion } from '../ocrRegionModel';
import {
  createOcrWriterInsertionCandidate,
  createOcrWriterInsertionQueue,
} from '../ocrWriterInsertion';
import {
  createOcrProjectPayload,
} from '../ocrProjectCodec';
import { useOcrStore } from '../ocrStore';
import {
  createOcrProjectPayloadFromStore,
  hydrateOcrStoreFromProjectPayload,
  normalizeOcrProjectPayloadForDocument,
  summarizeOcrProjectPayload,
} from '../ocrHydrationBridge';

describe('ocrHydrationBridge', () => {
  beforeEach(() => {
    useOcrStore.getState().clearOcr();
  });

  it('returns non-restored result when payload is missing', () => {
    const result = hydrateOcrStoreFromProjectPayload({
      payload: null,
    });

    expect(result.restored).toBe(false);
    expect(result.diagnostics[0].code).toBe('NO_OCR_PROJECT_PAYLOAD');
    expect(useOcrStore.getState().result).toBeNull();
  });

  it('hydrates OCR store from project payload', async () => {
    const payload = await makePayload('doc-hydrate');

    const result = hydrateOcrStoreFromProjectPayload({
      payload,
      expectedDocumentFingerprint: 'doc-hydrate',
    });

    const state = useOcrStore.getState();

    expect(result.restored).toBe(true);
    expect(result.documentFingerprint).toBe('doc-hydrate');
    expect(state.documentFingerprint).toBe('doc-hydrate');
    expect(state.result?.pages).toHaveLength(1);
    expect(state.corrections).toHaveLength(1);
    expect(state.regions).toHaveLength(1);
    expect(state.searchIndex).not.toBeNull();
    expect(state.confidenceSummary?.totalWords).toBeGreaterThan(0);
    expect(result.writerInsertionQueue.candidates).toHaveLength(1);
  });

  it('normalizes fingerprint when expected document differs', async () => {
    const payload = await makePayload('old-doc');

    const result = hydrateOcrStoreFromProjectPayload({
      payload,
      expectedDocumentFingerprint: 'new-doc',
    });

    const state = useOcrStore.getState();

    expect(result.restored).toBe(true);
    expect(result.diagnostics.some((item) => item.code === 'DOCUMENT_FINGERPRINT_MISMATCH')).toBe(true);
    expect(state.documentFingerprint).toBe('new-doc');
    expect(state.result?.documentFingerprint).toBe('new-doc');
    expect(state.corrections[0].documentFingerprint).toBe('new-doc');
    expect(state.regions[0].documentFingerprint).toBe('new-doc');
    expect(result.writerInsertionQueue.candidates[0].element.documentFingerprint).toBe('new-doc');
  });

  it('creates OCR project payload from current OCR store', async () => {
    const payload = await makePayload('doc-store-export');

    hydrateOcrStoreFromProjectPayload({
      payload,
      expectedDocumentFingerprint: 'doc-store-export',
    });

    const exported = createOcrProjectPayloadFromStore({
      writerInsertionQueue: payload.writerInsertionQueue,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });

    expect(exported.manifest.documentFingerprint).toBe('doc-store-export');
    expect(exported.result?.pages).toHaveLength(1);
    expect(exported.corrections).toHaveLength(1);
    expect(exported.regions).toHaveLength(1);
    expect(exported.writerInsertionQueue.candidates).toHaveLength(1);
  });

  it('summarizes OCR project payload', async () => {
    const payload = await makePayload('doc-summary');

    const summary = summarizeOcrProjectPayload(payload);

    expect(summary.hasPayload).toBe(true);
    expect(summary.documentFingerprint).toBe('doc-summary');
    expect(summary.pages).toBe(1);
    expect(summary.corrections).toBe(1);
    expect(summary.regions).toBe(1);
    expect(summary.writerInsertionCandidates).toBe(1);
    expect(summary.searchableWords).toBeGreaterThan(0);

    expect(summarizeOcrProjectPayload(null).hasPayload).toBe(false);
  });

  it('normalizes OCR project payload for another document', async () => {
    const payload = await makePayload('old-doc');

    const normalized = normalizeOcrProjectPayloadForDocument(
      payload,
      'normalized-doc',
    );

    expect(normalized.manifest.documentFingerprint).toBe('normalized-doc');
    expect(normalized.result?.documentFingerprint).toBe('normalized-doc');
    expect(normalized.corrections[0].documentFingerprint).toBe('normalized-doc');
    expect(normalized.regions[0].documentFingerprint).toBe('normalized-doc');
    expect(normalized.writerInsertionQueue.candidates[0].element.documentFingerprint).toBe('normalized-doc');
  });

  it('marks restored project results lacking coverage metadata as legacy-predates-coverage unverified', async () => {
    const payload = await makePayload('doc-legacy-restore');
    if (payload.result) {
      delete payload.result.coverage;
    }

    const hydrated = hydrateOcrStoreFromProjectPayload({
      payload,
      expectedDocumentFingerprint: 'doc-legacy-restore',
    });

    expect(hydrated.restored).toBe(true);
    const cov = useOcrStore.getState().result?.coverage;
    expect(cov?.verified).toBe(false);
    expect(cov?.verificationReason).toBe('legacy-predates-coverage');
  });

  it('reports sourceFingerprintMatched false and marks store mismatch when expected document differs', async () => {
    const payload = await makePayload('source-a');
    if (payload.result) {
      payload.result.pages[0]!.geometryProvenance = 'pdf-user-space-v2';
    }

    const mismatch = hydrateOcrStoreFromProjectPayload({
      payload,
      expectedDocumentFingerprint: 'source-b',
    });
    expect(mismatch.sourceFingerprintMatched).toBe(false);
    expect(useOcrStore.getState().sourceFingerprintMismatch).toBe(true);

    const matched = hydrateOcrStoreFromProjectPayload({
      payload,
      expectedDocumentFingerprint: 'source-a',
    });
    expect(matched.sourceFingerprintMatched).toBe(true);
    expect(useOcrStore.getState().sourceFingerprintMismatch).toBe(false);
  });
});

async function makePayload(documentFingerprint: string) {
  const result = await mockOcrEngine.recognize({
    documentFingerprint,
    profile: getOcrProfile('clean-scan'),
    pages: [
      {
        pageIndex: 0,
        imageBytes: new Uint8Array([1, 2, 3]),
        width: 595,
        height: 842,
      },
    ],
  });

  return createOcrProjectPayload({
    documentFingerprint,
    result,
    corrections: [
      createOcrCorrection({
        id: 'correction-1',
        documentFingerprint,
        pageIndex: 0,
        targetId: result.pages[0].words![0].id,
        targetType: 'word',
        originalText: result.pages[0].words![0].text,
        correctedText: 'Corrected',
        bbox: result.pages[0].words![0].bbox,
        now: '2026-01-01T00:00:00.000Z',
      }),
    ],
    regions: [
      createOcrRegion({
        id: 'region-1',
        documentFingerprint,
        pageIndex: 0,
        mode: 'text',
        bbox: {
          x: 60,
          y: 620,
          width: 420,
          height: 180,
        },
        now: '2026-01-01T00:00:00.000Z',
      }),
    ],
    writerInsertionQueue: createOcrWriterInsertionQueue([
      createOcrWriterInsertionCandidate({
        source: 'ocrRegion',
        element: makeWriterElement(documentFingerprint),
      }),
    ]),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
}

function makeWriterElement(documentFingerprint: string): WriterElementV2 {
  return {
    id: 'ocr-text-1',
    documentFingerprint,
    pageIndex: 0,
    type: 'richTextBox',
    rect: {
      x: 72,
      y: 640,
      width: 220,
      height: 80,
    },
    plainText: 'OCR text',
    style: {
      zIndex: 10,
      fontFamily: 'Aptos',
      fontSize: 11,
      textColor: '#111827',
      backgroundColor: 'transparent',
      borderColor: 'transparent',
      borderWidth: 0,
      padding: 4,
      opacity: 1,
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    locked: false,
    hidden: false,
  };
}
