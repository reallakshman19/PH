import React from 'react';
import { loadAnnotationSnapshotOrNull, saveAnnotations } from '@/core/annotations/persistence';
import { readAnnotationRecoveryDraft, writeAnnotationRecoveryDraft, clearSupersededAnnotationDraft } from '@/core/document/annotationRecoveryDraft';
import { useAnnotationStore } from '@/core/annotations/store';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { useToastStore } from '@/core/toast/store';
import { debug as logDebug, error as logError, warn as logWarn } from '@/core/logger/service';
import { summarizeNativeAnnotationCoverage } from '@/core/pdf-annotations/nativeCoverageAudit';
import { verifiedNativeWriteEvidence } from '@/core/annotations/nativeWriteEvidence';
import { restoreNativeCalloutDecoration } from '@/core/annotations/nativeInteropFidelity';
import {isNativeFreeTextRigidTransform} from '@/core/annotations/freeTextRigidGeometry';
import {
  authorizedEditFields,
  nativeEditableFields,
  type NativeEditableField,
  type VerifiedNativeEditField,
  isValidNativeDeletionTombstone,
  type NativeDeletionTombstone,
  type NativeIntegrityState,
} from '@/core/annotations/nativeIntegrity';
import { ensureAnnotationHasNormalizedGeometry } from '@/core/annotations/normalized';
import type { PdfAnnotation } from '@/core/annotations/types';
import { readNativePdfAnnotations } from '@/core/pdf-annotations/nativeAnnotationReader';

function nativeFieldValue(item: PdfAnnotation, field: NativeEditableField): unknown {
  return field === 'rect' ? item.rect : item.data[field];
}

function sameNativeValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Stable across local edits: a native PDF object belongs to one source page. */
function nativeSourceKey(annotation: PdfAnnotation): string {
  return JSON.stringify([
    annotation.pageNumber,
    annotation.data.nativeSourceRef ?? annotation.data.nativeOriginalName ?? annotation.id,
  ]);
}

function addUniqueSourceMatch(
  matches: Map<string, PdfAnnotation>,
  ambiguous: Set<string>,
  key: string,
  item: PdfAnnotation,
): void {
  if (ambiguous.has(key)) return;
  if (matches.has(key)) {
    matches.delete(key);
    ambiguous.add(key);
    return;
  }
  matches.set(key, item);
}

// Some PDF notes and replies have no PDF dates. The reader supplies a
// timestamp when it opens them. Those timestamps can change without edits.
function reviewRecoveryContent(review: PdfAnnotation['data']['review']) {
  if (!review) return;
  return {
    author: review.author, status: review.status, statusAuthor: review.statusAuthor,
    title: review.title, category: review.category,
    replies: review.replies.map(reply => ({
      id: reply.id, author: reply.author, content: reply.content, parentReplyId: reply.parentReplyId,
    })),
  };
}


const recoveryDataFields = [
  'reviewStatus', 'nativeDeletedReplyIds', 'nativeBoxShapeTurn', 'nativeMarkupTurn',
  'nativeInkQuarterTurns', 'nativeLineQuarterTurns', 'nativePolygonQuarterTurns',
  'points', 'paths', 'textMarkupQuads', 'locked', 'zIndex', 'title', 'content', 'style', 'isCollapsed',
  'cloudArcRadius', 'cloudInverted', 'cloudArcStyle',
] as const;

interface UseAnnotationPersistenceArgs {
  confirmRecovery: (count: number, signal: AbortSignal) => Promise<boolean>;
  documentKey: string | null;
  workingBytes: Uint8Array | null;
  annotations: PdfAnnotation[];
  setAnnotations: (annotations: PdfAnnotation[]) => void;
  setRestoredCount: (count: number) => void;
}

export function useAnnotationPersistence({
  documentKey,
  workingBytes,
  annotations,
  setAnnotations,
  setRestoredCount,
  confirmRecovery,
}: UseAnnotationPersistenceArgs): void {
  const generation = useSessionStore(getDocumentSessionGeneration);
  const hydratedDocumentKey = useAnnotationStore((state) => state.hydratedDocumentKey);
  const nativeDeletionTombstones = useAnnotationStore((state) => state.nativeDeletionTombstones);
  const lastPersistedSnapshotRef = React.useRef<{
    documentKey: string | null;
    annotations: PdfAnnotation[] | null;
    tombstones: NativeDeletionTombstone[] | null;
  }>({ documentKey: null, annotations: null, tombstones: null });
  // A parent may supply a freshly allocated callback on every render. Only
  // the PDF revision, not that callback identity, may restart source hydration.
  const lastHydratedGeneration = React.useRef<number | null>(null);
  const declinedDraft = React.useRef<{ generation: number; key: string; updatedAt: number | undefined } | null>(null);
  const confirmRecoveryCallback = React.useRef(confirmRecovery);
  const restoredCountCallback = React.useRef(setRestoredCount);
  React.useLayoutEffect(() => {
    restoredCountCallback.current = setRestoredCount;
    confirmRecoveryCallback.current = confirmRecovery;
  }, [setRestoredCount, confirmRecovery]);
  // Publish the gate before the browser can interact with the new page.
  // Cache and PDF reads below still run asynchronously.
  React.useLayoutEffect(() => {
    const recoveryRequest = new AbortController();
    let cancelled = false;
    const ownsSource = () => !cancelled
      && getDocumentSessionGeneration() === generation
      && useSessionStore.getState().documentKey === documentKey
      && useSessionStore.getState().workingBytes === workingBytes;
    const loadStored = async () => {
      if (!documentKey || !workingBytes || !ownsSource()) return;
      restoredCountCallback.current(0);
      useAnnotationStore.setState({
        hydratedDocumentKey: null,
        nativeIntegrity: { status: 'LOADING', documentKey },
        nativeDeletionTombstones: [],
      });
      const before = useAnnotationStore.getState().annotations;
      // Local recovery metadata must never block source-native PDF import.
      // An unavailable IndexedDB cache is an inconvenience, not a reason to
      // display genuinely native annotations as an uneditable flat page.
      let snapshot: Awaited<ReturnType<typeof loadAnnotationSnapshotOrNull>> = null;
      let cacheUnavailable = false;
      try {
        snapshot = await loadAnnotationSnapshotOrNull(documentKey);
      } catch (err) {
        cacheUnavailable = true;
        if (ownsSource()) logError('annotation', 'Native overlay cache unavailable; importing from PDF', {
          error: String(err), documentKey,
        });
      }
      if (!ownsSource()) return;
      const fallback = await readAnnotationRecoveryDraft(documentKey);
      if (!ownsSource()) return;
      const useFallback = fallback && (!snapshot || fallback.updatedAt > (snapshot.updatedAt ?? 0));
      if (useFallback) {
        if (snapshot && fallback.incomplete) {
          // Archive the conflicting primary before using the separate working draft.
          try { await writeAnnotationRecoveryDraft(documentKey, snapshot, true, 'disputed'); }
          catch { /* primary remains untouched */ }
        }
        snapshot = fallback;
        cacheUnavailable = cacheUnavailable || fallback.incomplete;
        logWarn('annotation', 'Recovered separate annotation draft; native source reconciliation still applies', { documentKey });
      }
      if (!ownsSource()) return;
      const priorDecline = declinedDraft.current;
      const skipDeclinedSnapshot = Boolean(snapshot && priorDecline?.generation === generation
        && priorDecline.key === documentKey && priorDecline.updatedAt === snapshot.updatedAt);
      if (skipDeclinedSnapshot) snapshot = null;
      const stored = snapshot?.annotations ?? null;
      let imported: Awaited<ReturnType<typeof readNativePdfAnnotations>>;
      try {
        imported = await readNativePdfAnnotations(workingBytes);
      } catch (err) {
        if (ownsSource()) {
          useAnnotationStore.setState({
            nativeIntegrity: { status: 'FAILED', documentKey, reason: 'Native PDF parser failed' },
          });
          logError('annotation', 'Failed to parse native PDF annotations', {
            error: String(err), documentKey,
          });
          useToastStore.getState().addToast({
            type: 'error',
            title: 'Native annotations unavailable',
            message: 'PDF annotation import failed. Source markup may be visible only in another viewer; the PDF was not flattened.',
          });
        }
        return;
      }
      if (!ownsSource()) return;
      const assertModelUnchanged = () => {
        if (useAnnotationStore.getState().annotations !== before) {
          throw new Error('Annotations changed before the native document finished loading.');
        }
      };
      assertModelUnchanged();
      const sourceByKey = new Map<string, PdfAnnotation>();
      const sourceByRef = new Map<string, PdfAnnotation>();
      const sourceByText = new Map<string, PdfAnnotation>();
      const sourceByPos = new Map<string, PdfAnnotation>();
      const ambiguousText = new Set<string>();
      const ambiguousPos = new Set<string>();
      for (const item of imported.annotations) {
        if (item.data.nativeSourceRef) {
          sourceByRef.set(`${item.pageNumber}\u0000${item.data.nativeSourceRef}`, item);
        }
        sourceByKey.set(`${item.pageNumber}\u0000${item.id}`, item);
        if (item.data.nativeOriginalName) {
          sourceByKey.set(`${item.pageNumber}\u0000${item.data.nativeOriginalName}`, item);
        }
        const strippedId = item.id.replace(/^pdfhub-native-p\d+:/, '');
        sourceByKey.set(`${item.pageNumber}\u0000${strippedId}`, item);
        if (item.data.text) {
          const normText = item.data.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
          addUniqueSourceMatch(sourceByText, ambiguousText, `${item.pageNumber}\u0000${normText}`, item);
        }
        addUniqueSourceMatch(sourceByPos, ambiguousPos, `${item.pageNumber}\u0000${Math.round(item.rect.x)}:${Math.round(item.rect.y)}`, item);
      }
      // Legacy source-key baselines are NOT deletion authorization. Only a
      // persisted explicit deletion command for the exact original PDF object
      // can omit that object during recovery.
      const sourceIds = new Set(imported.annotations.map(nativeSourceKey));
      const pageIds = useSessionStore.getState().pageGraph?.pages ?? [];
      const persistedTombstones = snapshot?.nativeDeletionTombstones ?? [];
      // The source appearing in a recovered snapshot means a deletion was
      // undone or conflicted with the cached model. Favor preservation and
      // revoke the stale command before it can suppress a future import.
      const restoredNativeKeys = new Set((snapshot?.annotations ?? [])
        .filter((item) => item.data.nativeSourceRef && !item.data.nativeCopySource)
        .map(nativeSourceKey));
      const validTombstones: NativeDeletionTombstone[] = [];
      const invalidTombstones: NativeDeletionTombstone[] = [];
      for (const item of persistedTombstones) {
        const key = JSON.stringify([item.pageNumber, item.sourceRef]);
        if (restoredNativeKeys.has(key)) continue; // Undo wins over stale tombstone.
        if (isValidNativeDeletionTombstone(item)
          && item.sourceRevision === documentKey
          && sourceIds.has(key)
          && pageIds[item.pageNumber - 1]?.pageId === item.pageId) {
          validTombstones.push(item);
        } else invalidTombstones.push(item);
      }
      // A source/page-valid tombstone is only a claim until its originating
      // user command can be found in independently persisted history. Check
      // BEFORE suppressing any PDF-native root from the user-visible model.
      // Old sidecars without issued history remain recoverable, not writable.
      let journalUnverified = false;
      const verifiedFields = new Map<string, VerifiedNativeEditField[]>();
      const hasSourceEditClaims = Boolean(stored?.some((item) => {
        if (!item.data.nativeSourceRef || !item.data.nativeEditProvenance || item.data.nativeCopySource) return false;
        const source = sourceByRef.get(`${item.pageNumber}\u0000${item.data.nativeSourceRef}`);
        return !source || nativeEditableFields.some(field => {
          const value = field === 'leaders' ? restoreNativeCalloutDecoration(item.data, source,item.rect).leaders : nativeFieldValue(item, field);
          return !sameNativeValue(value, nativeFieldValue(source, field));
        });
      }));
      if (validTombstones.length || hasSourceEditClaims) {
        try {
          const evidence = await verifiedNativeWriteEvidence({
            sourceRevision: documentKey, baseBytes: workingBytes,
            annotations: stored ?? imported.annotations,
            tombstones: validTombstones,
            journalStoreId: useSessionStore.getState().historyJournalStoreId,
            importedSourceAnnotations: imported.annotations,
          });
          for (const field of evidence.verifiedEditFields) {
            const key = JSON.stringify([field.pageNumber, field.sourceRef]);
            const existing = verifiedFields.get(key);
            if (existing) existing.push(field);
            else verifiedFields.set(key, [field]);
          }
        } catch (err) {
          journalUnverified = true;
          logWarn('annotation', 'Recovered native commands lack issued history; protecting original PDF objects', {
            documentKey, error: String(err),
          });
          // Never hide an original native object on the authority of an
          // unverified cache tombstone. Keep the questionable cache in place
          // for explicit recovery rather than replacing it on autosave.
          invalidTombstones.push(...validTombstones);
          validTombstones.length = 0;
        }
        if (!ownsSource()) return;
        assertModelUnchanged();
      }
      const deletedSourceKeys = new Set(validTombstones.map((item) =>
        JSON.stringify([item.pageNumber, item.sourceRef])));
      const unmatchedCachedNative: string[] = [];
      const unresolvedCachedEdits: string[] = [];
      const matchedSourceKeys = new Set<string>();
      // A capsule's page/ref namespace is never that of the destination PDF.
      // Resolve each immutable donor once and keep unresolved copies in the
      // model rather than matching them to unrelated destination artwork.
      const externalSources=new Map<string,PdfAnnotation[]>();
      const externalIds=new Set((stored??[]).flatMap(item=>item.data.nativeCopySource?.assetId?[item.data.nativeCopySource.assetId]:[]));
      const missingExternal:string[]=[];
      if(externalIds.size){
        const {loadNativeClipboardSource}=await import('@/core/pdf-annotations/nativeClipboardSource');
        for(const assetId of externalIds){
          try{externalSources.set(assetId,(await readNativePdfAnnotations(await loadNativeClipboardSource(assetId))).annotations);}
          catch(cause){logWarn('annotation','Native clipboard recovery backing unavailable',{assetId,error:String(cause)});}
          if(!ownsSource())return;
          assertModelUnchanged();
        }
      }
      const restored = stored === null ? imported.annotations : stored.map((item) => {
        const origin = item.data.nativeCopySource;
        if(origin?.assetId){
          const candidates=(externalSources.get(origin.assetId)??[]).filter(source=>source.pageNumber===origin.pageNumber
            &&(source.data.nativeOriginalName??source.id)===origin.nativeName&&!source.data.nativeIdentityAmbiguous&&source.type===item.type);
          const data={...item.data};
          delete data.nativeSourceRef;delete data.nativeOriginalName;delete data.nativeEditProvenance;
          if(candidates.length!==1){missingExternal.push(item.id);return {...item,data};}
          const source=candidates[0];
          // User-owned copy geometry and review data stay intact. Refresh
          // only the appearance's actual source identity and bounds.
          for(const key of ['nativeAppearanceRef','nativeAppearanceRect','nativeAppearanceBodyRect','nativeAppearancePageRotation',
            'nativeAppearanceRotation','nativeAppearanceImported','nativeStampAppearanceKind','nativeStampRotationReadOnly','hasCustomAppearance',
            'nativeBoxShapeImported','nativeBoxShapeHasAppearance','nativeBoxShapeSourceHash','nativeBoxShapeGenerated','nativeBoxShapeGeneratedOrientation',
            'nativeMarkupRotationSourceHash','nativeMarkupGeneratedAppearance'] as const){
            if(source.data[key]!==undefined)Object.assign(data,{[key]:source.data[key]});else delete data[key];
          }
          return {...item,data};
        }
        const pageNum = origin?.pageNumber ?? item.pageNumber;
        const rawKey = origin?.nativeName ?? item.data.nativeOriginalName ?? item.id;
        const normItemText = item.data.text
          ? item.data.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
          : '';
        // Do not identify an application-created overlay as a PDF native
        // object solely because its text or coordinates happen to overlap.
        const canMatchByAppearance = Boolean(
          origin || item.data.nativeSourceRef || item.data.nativeOriginalName
          || item.id.startsWith('native:p') || item.id.startsWith('pdfhub-native-p'),
        );
        const source = item.data.nativeSourceRef && !origin
          ? sourceByRef.get(`${pageNum}\u0000${item.data.nativeSourceRef}`)
          : sourceByKey.get(`${pageNum}\u0000${rawKey}`)
            ?? sourceByKey.get(`${pageNum}\u0000${rawKey.replace(/^pdfhub-native-p\d+:/, '')}`)
            ?? sourceByKey.get(`${pageNum}\u0000${item.id}`)
            ?? (canMatchByAppearance && normItemText
              ? sourceByText.get(`${pageNum}\u0000${normItemText}`)
              : undefined)
            ?? (canMatchByAppearance
              ? sourceByPos.get(`${pageNum}\u0000${Math.round(item.rect.x)}:${Math.round(item.rect.y)}`)
              : undefined);
        if (!source && item.data.nativeSourceRef && !origin) {
          unmatchedCachedNative.push(nativeSourceKey(item));
          // This cache record claims an original PDF object that no longer
          // exists under that identity. Preserve it in recovery, but do not
          // render it as a new app overlay on top of the actual PDF.
          return null;
        }
        // A copied overlay can reference its original source without
        // representing that native object on the source page.
        if (source && !origin) matchedSourceKeys.add(nativeSourceKey(source));
        const data = source && !origin
          ? { ...restoreNativeCalloutDecoration(item.data, source,item.rect) }
          : { ...item.data };
        delete data.nativeSourceRef;
        delete data.nativeAppearanceRef;
        delete data.nativeAppearanceRect;
        delete data.nativeAppearanceBodyRect;
        delete data.nativeCalloutAttachment;
        delete data.nativeCalloutLeaderReadOnly;
        delete data.nativeCalloutResizeReadOnly;
        delete data.nativeAppearanceImported;
        delete data.nativeAppearanceRotation;
        delete data.nativeAppearancePageRotation;
        delete data.nativeFreeTextSourceRotation;
        delete data.nativeStampRotationReadOnly;
        delete data.nativeBoxShapeImported;
        delete data.nativeBoxShapeHasAppearance;
        delete data.nativeBoxShapeSourceHash;
        delete data.nativeBoxShapeGenerated;
        delete data.nativeBoxShapeGeneratedOrientation;
        delete data.nativeMarkupRotationSourceHash;
        delete data.nativeMarkupPreviewOffset;
        delete data.nativeMarkupGeneratedAppearance;
        let effectiveRect = item.rect;
        // The actual /Subtype and /IT own the native type. A stale sidecar
        // cannot silently convert an unchanged /FreeText into a callout.
        const resolvedType: PdfAnnotation['type'] = origin ? item.type : source?.type ?? item.type;
        if (source) {
          // A sidecar cannot authorize a visual edit without revision-bound,
          // per-field user edit provenance. Source fields win by default.
          const edited = new Set<NativeEditableField>();
          if (!origin && item.data.nativeSourceRef) {
            const claimed = authorizedEditFields(item, source, documentKey);
            const attested = verifiedFields.get(nativeSourceKey(source)) ?? [];
            let unresolved = false;
            for (const field of nativeEditableFields) {
              // Legacy rich-callout decoration is already restored from the source.
              // Do not misclassify discarded stale branch cache as a user edit.
              const value = field === 'leaders' ? data.leaders : nativeFieldValue(item, field);
              if (sameNativeValue(value, nativeFieldValue(source, field))) continue;
              if (claimed.has(field) && attested.some(proof =>
                proof.field === field && sameNativeValue(proof.value, value))) {
                edited.add(field);
              } else unresolved = true;
            }
            if (unresolved) unresolvedCachedEdits.push(nativeSourceKey(source));
          }
          if (edited.size && data.nativeEditProvenance) {
            data.nativeEditProvenance = { ...data.nativeEditProvenance, fields: [...edited] };
          } else {
            // A stale claim for identical source content is not a pending edit.
            delete data.nativeEditProvenance;
          }
          delete data.nativeMarkupDraft;
          if (!origin) {
            // Canonical geometry below is reconciled field by field. Cached
            // normalized coordinates must not reintroduce a denied edit.
            delete data.geometryVersion;
            delete data.normalizedGeometry;
          }
          // A native copy is a new user-owned overlay. Its original supplies
          // artwork, *not* the authoritative text, position or leader geometry.
          // Restoring source /Rect here teleports pasted stamps/callouts to the
          // original on refresh or Undo (including when the page was rotated).
          if (!origin) {
            if (!edited.has('rect')) effectiveRect = source.rect;
            for (const key of nativeEditableFields) {
              if (key === 'rect' || edited.has(key)) continue;
              if (source.data[key] !== undefined) {
                (data as Record<string, unknown>)[key] = source.data[key];
              } else {
                delete data[key];
              }
            }
          }
          // Classify from the native source, never a potentially stale
          // editable/generated flag restored from a sidecar.
          if (item.type === 'stamp') {
            if (source.data.nativeStampAppearanceKind) data.nativeStampAppearanceKind = source.data.nativeStampAppearanceKind;
            else delete data.nativeStampAppearanceKind;
            if (source.data.nativeStampAppearanceKind === 'generated') {
              const sourceBasis = source.data.nativeStampBasisRotation ?? 0;
              const graph = useSessionStore.getState().pageGraph;
              const sourceRotation = graph?.pages[(origin?.pageNumber ?? source.pageNumber) - 1]?.rotation
                ?? source.data.nativeAppearancePageRotation;
              const targetRotation = graph?.pages[item.pageNumber - 1]?.rotation;
              data.nativeStampBasisRotation = origin && sourceRotation !== undefined && targetRotation !== undefined
                ? ((sourceBasis + targetRotation - sourceRotation) % 360 + 360) % 360 : sourceBasis;
              if (origin) data.nativeStampCopySourceBasisRotation = sourceBasis;
              else delete data.nativeStampCopySourceBasisRotation;
            } else {
              delete data.nativeStampBasisRotation;
              delete data.nativeStampCopySourceBasisRotation;
            }
            if (source.data.hasCustomAppearance) data.hasCustomAppearance = true;
            else delete data.hasCustomAppearance;
            if (source.data.nativeStampRotationReadOnly) data.nativeStampRotationReadOnly = true;
          }
          if (item.type === 'shape-rect' || item.type === 'shape-ellipse' || item.type === 'shape-cloud') {
            data.nativeBoxShapeImported = true;
            data.nativeBoxShapeHasAppearance = Boolean(source.data.nativeBoxShapeHasAppearance);
            if (source.data.nativeBoxShapeSourceHash) data.nativeBoxShapeSourceHash = source.data.nativeBoxShapeSourceHash;
            if (source.data.nativeBoxShapeGenerated) {
              data.nativeBoxShapeGenerated = true;
              data.nativeBoxShapeGeneratedOrientation = source.data.nativeBoxShapeGeneratedOrientation;
            }
          }
          if (source.data.nativeMarkupRotationSourceHash) {
            data.nativeMarkupRotationSourceHash = source.data.nativeMarkupRotationSourceHash;
            if (source.data.nativeMarkupGeneratedAppearance) data.nativeMarkupGeneratedAppearance = true;
            const graph = useSessionStore.getState().pageGraph;
            const from = graph?.pages[(origin?.pageNumber ?? source.pageNumber) - 1]?.rotation;
            const to = graph?.pages[item.pageNumber - 1]?.rotation;
            const offset = (source.data.nativeMarkupPreviewOffset ?? 0) + (origin && from !== undefined && to !== undefined ? (from - to) / 90 : 0);
            if (Number.isInteger(offset)) data.nativeMarkupPreviewOffset = ((offset % 4) + 4) % 4;
          }
          if (!origin) {
            // The source /NM remains the writer/deletion identity even if a
            // stale sidecar renamed the UI ID. Never trust its cached name.
            const sourceName = source.data.nativeOriginalName ?? source.id;
            if (item.id !== source.id || source.data.nativeOriginalName) {
              data.nativeOriginalName = sourceName;
            } else {
              delete data.nativeOriginalName;
            }
            if (source.data.nativeSourceRef) data.nativeSourceRef = source.data.nativeSourceRef;
          }
          if (source.data.nativeAppearanceRef) data.nativeAppearanceRef = source.data.nativeAppearanceRef;
          if (source.data.nativeAppearanceRect) data.nativeAppearanceRect = source.data.nativeAppearanceRect;
          if (source.data.nativeAppearanceBodyRect) data.nativeAppearanceBodyRect = source.data.nativeAppearanceBodyRect;
          if (!origin && source.data.nativeCalloutAttachment) data.nativeCalloutAttachment = source.data.nativeCalloutAttachment;
          if (!origin && source.data.nativeCalloutLeaderReadOnly) data.nativeCalloutLeaderReadOnly = true;
          if (!origin && source.data.nativeCalloutResizeReadOnly) data.nativeCalloutResizeReadOnly = true;
          if (source.data.nativeAppearanceImported) data.nativeAppearanceImported = true;
          // A legacy sidecar can contain edits but no explicit AP dirty marker.
          // Do not show the stale source artwork over an edited text/shape.
          if (!origin && source.data.nativeAppearanceImported && edited.size > 0
            && !isNativeFreeTextRigidTransform(source,effectiveRect,{...data,nativeSourceRef:source.data.nativeSourceRef})) {
            data.nativeAppearanceDirty = true;
          } else if (!origin) {
            delete data.nativeAppearanceDirty;
          }
          if (source.data.nativeAppearanceRotation !== undefined) data.nativeAppearanceRotation = source.data.nativeAppearanceRotation;
          if (source.data.nativeAppearancePageRotation !== undefined) data.nativeAppearancePageRotation = source.data.nativeAppearancePageRotation;
          if(!origin&&source.data.nativeFreeTextSourceRotation!==undefined)data.nativeFreeTextSourceRotation=source.data.nativeFreeTextSourceRotation;
        }
        return { ...item, type: resolvedType, rect: effectiveRect, data };
      }).filter((item): item is PdfAnnotation => item !== null);
      // A missing or corrupted cached entry is NOT an explicit deletion.
      // Only source-revision/page-matched deletion commands suppress recovery.
      const missingSource = stored === null ? [] : imported.annotations.filter((item) => {
        const key = nativeSourceKey(item);
        return !matchedSourceKeys.has(key) && !deletedSourceKeys.has(key);
      });
      // Admission already measured every page. Normalize geometry before
      // publishing COMPLETE so a late annotation-array replacement cannot
      // invalidate a print/export that just obtained the ready snapshot.
      const graph = useSessionStore.getState().pageGraph;
      const normalize = (annotation: PdfAnnotation) => {
        const page = graph?.pages[annotation.pageNumber - 1];
        if (!page || page.width <= 0 || page.height <= 0) return annotation;
        const rotated = page.rotation === 90 || page.rotation === 270;
        return ensureAnnotationHasNormalizedGeometry(annotation, {
          width: rotated ? page.height : page.width,
          height: rotated ? page.width : page.height,
        });
      };
      let model = [...restored, ...missingSource].map(normalize);
      const changedCount = stored === null ? 0 : validTombstones.length + restored.filter((item) => {
        if (item.data.nativeCopySource) return true;
        const source = item.data.nativeSourceRef
          ? sourceByRef.get(`${item.pageNumber}\u0000${item.data.nativeSourceRef}`)
          : sourceByKey.get(`${item.pageNumber}\u0000${item.id}`);
        return !source
          || nativeEditableFields.some(field => !sameNativeValue(nativeFieldValue(item, field), nativeFieldValue(source, field)))
          || !sameNativeValue(reviewRecoveryContent(item.data.review), reviewRecoveryContent(source.data.review))
          || recoveryDataFields.some(field => !sameNativeValue(item.data[field], source.data[field]));
      }).length;
      let openedAsSaved = skipDeclinedSnapshot;
      let confirmedCount = 0;
      if (snapshot && changedCount > 0 && lastHydratedGeneration.current !== generation) {
        const decision = await confirmRecoveryCallback.current(changedCount, recoveryRequest.signal);
        if (!ownsSource()) return;
        assertModelUnchanged();
        if (decision === true) {
          confirmedCount = changedCount;
        } else {
          openedAsSaved = true;
          declinedDraft.current = { generation, key: documentKey, updatedAt: snapshot.updatedAt };
          // Keep the original cache untouched. Archive the skipped draft too,
          // so future editing of the as-saved PDF cannot supersede the only copy.
          void writeAnnotationRecoveryDraft(documentKey, snapshot, false, 'disputed').catch(err => {
            if (!ownsSource()) return;
            logWarn('annotation', 'Could not archive the skipped annotation draft', { documentKey, error: String(err) });
            useToastStore.getState().addToast({
              type: 'info',
              title: 'Separate recovery copy unavailable',
              message: 'The skipped draft remains in the current cache. Reopen the original PDF to restore it before making new edits.',
            });
          });
          model = imported.annotations.map(normalize);
          validTombstones.length = 0;
        }
      }
      if (!ownsSource()) return;
      assertModelUnchanged();
      lastHydratedGeneration.current = generation;
      setAnnotations(model);
      const hydrated = useAnnotationStore.getState().annotations;
      const coverage = summarizeNativeAnnotationCoverage(
        imported.sourceRoots ?? [],
        imported.annotations,
        hydrated,
        validTombstones,
      );
      logDebug('annotation', 'Native annotation source → parser → model coverage', {
        documentKey,
        ...coverage,
      });
      if (coverage.missingFromParser.length
        || coverage.missingFromModel.length
        || coverage.duplicateInModel.length) {
        logWarn('annotation', 'Native annotation coverage is incomplete', {
          documentKey,
          missingFromParser: coverage.missingFromParser,
          missingFromModel: coverage.missingFromModel,
          duplicateInModel: coverage.duplicateInModel,
        });
      }
      const incomplete = (!openedAsSaved && (cacheUnavailable || journalUnverified
        || invalidTombstones.length > 0 || unmatchedCachedNative.length > 0
        || unresolvedCachedEdits.length > 0))
        || coverage.missingFromParser.length > 0
        || coverage.missingFromModel.length > 0
        || coverage.duplicateInModel.length > 0;
      const nativeIntegrity: NativeIntegrityState = {
        documentKey,
        status: incomplete ? 'INCOMPLETE' : 'COMPLETE',
        cacheState: cacheUnavailable ? 'UNAVAILABLE' : snapshot ? 'VALID' : 'EMPTY',
        ...(incomplete ? { reason: journalUnverified
          ? 'Native edit or deletion has no verified issued command history'
          : 'Native source/cache identity verification incomplete' } : {}),
      };
      useAnnotationStore.setState({
        hydratedDocumentKey: documentKey,
        nativeIntegrity,
        nativeDeletionTombstones: validTombstones,
      });
      restoredCountCallback.current(confirmedCount);
      if (confirmedCount > 0) useSessionStore.getState().setDirty(true);
      if (openedAsSaved) {
        lastPersistedSnapshotRef.current = { documentKey, annotations: hydrated, tombstones: validTombstones };
        return;
      }
      if(missingExternal.length)useToastStore.getState().addToast({type:'info',title:'Native resource recovery',message:missingExternal.length+' copied annotation(s) have missing source artwork. Editable models remain open; restore the matching resource recovery data.',duration:12000});
      if (incomplete) {
        lastPersistedSnapshotRef.current = { documentKey, annotations: hydrated, tombstones: validTombstones };
        if (snapshot && !useFallback) void writeAnnotationRecoveryDraft(documentKey, snapshot, true, 'disputed').catch(() => undefined);
        // Do not overwrite a potentially recoverable legacy draft with the
        // source-authoritative display model until the conflict is resolved.
        logWarn('annotation', 'Native recovery incomplete; Save will preserve original objects', {
          documentKey, unmatchedCachedNative, unresolvedCachedEdits,
          invalidTombstones: invalidTombstones.length,
        });
        useToastStore.getState().addToast({
          type: 'info',
          title: 'Native annotation recovery incomplete',
          message: 'Save remains available. Original annotations are preserved in recovery copies; unresolved changes remain separate.',
        });
        return;
      }
      // Persist only a verified source baseline. Missing cache entries never
      // authorize native deletion, and disputed drafts are left untouched.
      lastPersistedSnapshotRef.current = {
        documentKey,
        annotations: hydrated,
        tombstones: validTombstones,
      };
      const baselineAt = Date.now();
      void saveAnnotations(documentKey, hydrated, {
        nativeSourceKeys: imported.annotations.map(nativeSourceKey),
        nativeDeletionTombstones: validTombstones,
      }).then(() => { void clearSupersededAnnotationDraft(documentKey, baselineAt, { annotations: hydrated, nativeSourceKeys: null, nativeDeletionTombstones: validTombstones }); }).catch((err) => {
        void writeAnnotationRecoveryDraft(documentKey, { annotations: hydrated, nativeSourceKeys: imported.annotations.map(nativeSourceKey), nativeDeletionTombstones: validTombstones }, false).catch(() => undefined);
        if (ownsSource()) {
          useAnnotationStore.setState({
            nativeIntegrity: {
              status: 'INCOMPLETE', documentKey,
              reason: 'Native deletion and edit provenance could not be persisted',
              cacheState: 'UNAVAILABLE',
            },
          });
        }
        logError('annotation', 'Failed to persist native annotation baseline', {
          error: String(err), documentKey,
        });
      });
    };
    void loadStored().catch((err) => {
      if (!ownsSource()) return;
      useAnnotationStore.setState({
        nativeIntegrity: { status: 'FAILED', documentKey, reason: String(err) },
      });
      useToastStore.getState().addToast({
        type: 'error',
        title: 'Annotation loading interrupted',
        message: 'The current annotations were not overwritten. Save and export remain available as recovery copies.',
      });
      logError('annotation', 'Failed to hydrate native annotations', {
        error: String(err), documentKey,
      });
    });
    return () => { cancelled = true; recoveryRequest.abort(); };
  }, [documentKey, workingBytes, generation, setAnnotations]);

  React.useEffect(() => {
    if (!documentKey || hydratedDocumentKey !== documentKey) return;
    const incomplete = useAnnotationStore.getState().nativeIntegrity.status !== 'COMPLETE';
    const last = lastPersistedSnapshotRef.current;
    if (last.documentKey === documentKey
      && last.annotations === annotations
      && last.tombstones === nativeDeletionTombstones) {
      return;
    }

    const timer = window.setTimeout(() => {
      lastPersistedSnapshotRef.current = {
        documentKey,
        annotations,
        tombstones: nativeDeletionTombstones,
      };
      const snapshot = { annotations, nativeSourceKeys: null, nativeDeletionTombstones };
      const writeAt = Date.now();
      const persist = incomplete
        ? writeAnnotationRecoveryDraft(documentKey, snapshot, true)
        : saveAnnotations(documentKey, annotations, { nativeDeletionTombstones })
          .then(() => { void clearSupersededAnnotationDraft(documentKey, writeAt, snapshot); })
          .catch(() => writeAnnotationRecoveryDraft(documentKey, snapshot, false));
      void persist.catch(err => {
        logError('annotation', 'Annotation autosave failed', {
          documentKey,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, 400);

    return () => {
      clearTimeout(timer);
    };
  }, [annotations, nativeDeletionTombstones, documentKey, hydratedDocumentKey]);

  React.useEffect(() => {
    if (!documentKey || hydratedDocumentKey !== documentKey
      || useAnnotationStore.getState().nativeIntegrity.status !== 'COMPLETE') return;

    const flushNow = () => {
      const state = useAnnotationStore.getState();
      const last = lastPersistedSnapshotRef.current;
      if (last.documentKey === documentKey
        && last.annotations === state.annotations
        && last.tombstones === state.nativeDeletionTombstones) {
        return;
      }
      lastPersistedSnapshotRef.current = {
        documentKey,
        annotations: state.annotations,
        tombstones: state.nativeDeletionTombstones,
      };
      void saveAnnotations(documentKey, state.annotations, {
        nativeDeletionTombstones: state.nativeDeletionTombstones,
      }).catch(err => {
        logError('annotation', 'Annotation pagehide flush failed', {
          documentKey,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    };

    window.addEventListener('pagehide', flushNow);

    return () => {
      window.removeEventListener('pagehide', flushNow);
    };
  }, [documentKey, hydratedDocumentKey]);
}
