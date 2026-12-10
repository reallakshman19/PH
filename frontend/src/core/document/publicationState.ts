import { useAnnotationStore } from '@/core/annotations/store';
import { useCalloutStore } from '@/core/callout/store';
import { useAcroFormStore } from '@/core/pdf-forms/store';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import { loadAppBookmarks } from '@/core/bookmarks/persistence';
import type { AppBookmark } from '@/core/bookmarks/types';
import { warn } from '@/core/logger/service';

/** One revision and its immutable publication model references. No new storage
 * or authority is introduced: use the existing document and domain owners. */
export function capturePublicationState(owner: DocumentMutationOwner = captureDocumentMutationOwner()) {
  const annotations = useAnnotationStore.getState();
  const legacyElements = useCalloutStore.getState().elements;
  const form = useAcroFormStore.getState();
  const writer = useWriterV2Store.getState();
  const delta = form.documentKey === owner.session.documentKey && owner.session.documentKey
    ? form.getPublicationFieldValues() : undefined;
  const formFieldValues = delta && Object.keys(delta).length ? delta : undefined;
  return { owner, annotations, legacyElements, form, writer, formFieldValues };
}
export type PublicationState = ReturnType<typeof capturePublicationState>;

export function isPublicationStateCurrent(snapshot: PublicationState): boolean {
  const annotations = useAnnotationStore.getState();
  const form = useAcroFormStore.getState();
  const writer = useWriterV2Store.getState();
  return isDocumentMutationOwnerCurrent(snapshot.owner)
    && annotations.annotations === snapshot.annotations.annotations
    && annotations.nativeDeletionTombstones === snapshot.annotations.nativeDeletionTombstones
    && useCalloutStore.getState().elements === snapshot.legacyElements
    && form.documentKey === snapshot.form.documentKey
    && form.sourceValues === snapshot.form.sourceValues
    && form.values === snapshot.form.values
    && form.dirtyFieldNames === snapshot.form.dirtyFieldNames
    && writer.currentDocumentFingerprint === snapshot.writer.currentDocumentFingerprint
    && writer.documentMeta === snapshot.writer.documentMeta
    && writer.elements === snapshot.writer.elements
    && writer.assetRecords === snapshot.writer.assetRecords;
}

export async function loadPublicationBookmarks(documentKey: string | null | undefined): Promise<AppBookmark[]> {
  if (!documentKey || typeof indexedDB === 'undefined') return [];
  try { return await loadAppBookmarks(documentKey); }
  catch (error) {
    warn('session', 'Unable to load custom bookmarks for PDF outline export', { documentKey, error: String(error) });
    return [];
  }
}
