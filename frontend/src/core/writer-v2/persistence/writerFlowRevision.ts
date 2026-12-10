import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { useWriterV2Store, type WriterV2StoreState } from '../writerV2Store';
import type { WriterElementV2 } from '../types';

/** An in-place page edit publishes a new content hash, not a different open
 * document. The normalized Writer snapshot remains authoritative for that revision. */
let revision: { key: string; generation: number; bytes: Uint8Array | null } | undefined;

export function publishPdfFlowRevision(key: string) {
  revision = { key, generation: getDocumentSessionGeneration(), bytes: useSessionStore.getState().workingBytes };
}

export function hasPublishedPdfFlowRevision(key: string) {
  return revision?.key === key && revision.generation === getDocumentSessionGeneration()
    && revision.bytes === useSessionStore.getState().workingBytes && useWriterV2Store.getState().currentDocumentFingerprint === key;
}

export function ownsPdfOverlayRevision(current: WriterV2StoreState, key: string | null): boolean {
  return Boolean(key && current.currentDocumentFingerprint === key
    && current.documentMeta?.mode === 'pdfOverlay' && current.documentMeta.documentFingerprint === key
    && current.elements.every(element => element.documentFingerprint === key)
    && current.assetRecords.every(asset => asset.documentFingerprint === key));
}

export function rekeyPdfFlowWriterRevision(
  current: WriterV2StoreState, previousKey: string | null, nextKey: string, pageCount: number,
  elements: WriterElementV2[],
): Partial<WriterV2StoreState> | null {
  if (!ownsPdfOverlayRevision(current, previousKey) || current.documentMeta?.mode !== 'pdfOverlay'
      || elements.some(element => element.documentFingerprint !== previousKey && element.documentFingerprint !== nextKey)) return null;
  return {
    currentDocumentFingerprint: nextKey,
    documentMeta: { ...current.documentMeta, documentFingerprint: nextKey, pageCount },
    elements: elements.map(element => ({ ...element, documentFingerprint: nextKey })),
    assetRecords: current.assetRecords.map(asset => ({ ...asset, documentFingerprint: nextKey })),
  };
}
