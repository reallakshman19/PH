import type { WriterV2StoreState } from '../writerV2Store';
import type { WriterElementV2 } from '../types';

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
