import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { useWriterV2Store } from '../writerV2Store';
export { ownsPdfOverlayRevision, rekeyPdfFlowWriterRevision } from './writerRevisionOwnership';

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

