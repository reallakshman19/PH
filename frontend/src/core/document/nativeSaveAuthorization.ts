import { useSessionStore } from '@/core/session/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { verifiedNativeWriteEvidence } from '@/core/annotations/nativeWriteEvidence';

export async function getVerifiedNativeAuthorization() {
  const session = useSessionStore.getState();
  const state = useAnnotationStore.getState();
  const workingBytes = session.workingBytes;
  if (!workingBytes) {
    throw new Error('No working PDF is loaded');
  }
  if (session.isEncryptedSource) {
    throw new Error('Cannot safely rewrite a password-protected source PDF. Print or download the source file instead.');
  }
  if (
    !session.documentKey
    || state.hydratedDocumentKey !== session.documentKey
    || state.nativeIntegrity.documentKey !== session.documentKey
    || state.nativeIntegrity.status !== 'COMPLETE'
  ) {
    throw new Error('Cannot safely save: native annotation import integrity is incomplete.');
  }
  const sourceAnnotations = state.annotations;
  const tombstones = state.nativeDeletionTombstones;
  const evidence = await verifiedNativeWriteEvidence({
    sourceRevision: session.documentKey,
    baseBytes: workingBytes,
    annotations: sourceAnnotations,
    tombstones,
    journalStoreId: session.historyJournalStoreId,
  });
  if (
    useSessionStore.getState().documentKey !== session.documentKey
    || useAnnotationStore.getState().annotations !== sourceAnnotations
    || useAnnotationStore.getState().nativeDeletionTombstones !== tombstones
    || useAnnotationStore.getState().nativeIntegrity.status !== 'COMPLETE'
  ) {
    throw new Error('Native source or annotations changed during Save authorization.');
  }
  return {
    sourceRevision: session.documentKey,
    sourcePageIds: session.pageGraph?.pages.map((page) => page.pageId) ?? [],
    tombstones,
    ...evidence,
  };
}
