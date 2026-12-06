import { create } from 'zustand';
import { materializePdfCommand } from '../commands/types';
import {
  recordStateTransaction,
  writerHistoryState,
  type RecordStateTransactionInput,
} from '../document-history/stateTransaction';
import {
  commitDurableStateMutation,
} from '../document-history/durableStateTransaction';
import { getDocumentSessionGeneration, useSessionStore } from '../session/store';
import { useToastStore } from '../toast/store';
import type { PageGraph, PageNode } from '../pages/types';
import { remapAnnotationGeometry, translateCalloutLeaderData, planAnnotationGroupTransform, type AnnotationGroupTransform } from './geometryTransform';
import { useWriterV2Store } from '../writer-v2/writerV2Store';
import { useThumbnailRevisionStore } from '../thumbnails/thumbnailRevisionStore';
import { error as logError } from '../logger/service';
import {
  normalizeAnnotationReview,
  normalizeAnnotationReviews,
  withAnnotationReviewReply,
  withAnnotationReviewStatus,
} from '../review/annotationReview';
import {
  annotationForTargetPage,
  normalizeAnnotationPageAnchors,
} from './pageAnchor';
import {
  guardNativeInteropAnnotationPatch,
  markNativeAppearanceDirty,
} from './nativeInteropFidelity';
export { hasNativeRichTextSemantics } from './nativeInteropFidelity';
import {
  DEFAULT_SCALE_CALIBRATION,
  type ScaleCalibration,
} from './calibration';

import { v4 as uuidv4 } from 'uuid';
import {
  createNativeDeletionTombstone,
  isNativeAnnotationLoadPending,
  withNativeEditProvenance,
  type NativeDeletionTombstone,
  type NativeIntegrityState,
} from './nativeIntegrity';
import { prepareAppearanceData, type AppearanceUpdate } from './appearance';
import type { ReviewReply } from '../review/types';
import type {
  AnnotationData,
  AnnotationStyle,
  PdfAnnotation,
  ReviewStatus,
} from './types';

export type AlignMode =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'center-horizontal'
  | 'center-vertical';

export type DistributeMode = 'horizontal' | 'vertical';

export type AnnotationBatchItemStatus = 'changed' | 'unchanged-or-unsupported' | 'locked' | 'missing' | 'unresolved';
export interface AnnotationBatchItemResult { id: string; status: AnnotationBatchItemStatus; reason?: string }
export interface AnnotationBatchResult { committed: boolean; items: AnnotationBatchItemResult[] }

interface AnnotationState {
  annotations: PdfAnnotation[];
  /** Document key whose complete native annotation model has been loaded. */
  hydratedDocumentKey: string | null;
  /** Explicit native source integrity gate, never inferred from hydration alone. */
  nativeIntegrity: NativeIntegrityState;
  nativeDeletionTombstones: NativeDeletionTombstone[];
  activeAnnotationId: string | null;
  selectedAnnotationIds: string[];
  clipboard: PdfAnnotation[];
  /** Native appearance references are valid only in their source document. */
  clipboardDocumentKey: string | null;
  /** Page identities and geometry at the moment markup was copied. */
  clipboardPageSnapshot: string | null;
  /** Per-page drawing scale calibration for CAD dimensions and takeoffs. */
  pageCalibrations: Record<number, ScaleCalibration>;
}

// Keep the exact immutable source bytes only while the copied objects remain
// referenced by the clipboard. Build and persist a minimal resource capsule
// lazily, only when an imported object actually crosses documents.
const nativeClipboardBytes=new WeakMap<PdfAnnotation,Uint8Array>();
type ExternalClipboardOrigin={source:NonNullable<AnnotationData['nativeCopySource']>;model?:PdfAnnotation;persistent:boolean};
async function prepareExternalClipboardOrigin(item:PdfAnnotation):Promise<ExternalClipboardOrigin>{
  const prior=item.data.nativeCopySource;
  if(prior?.assetId)return {source:prior,persistent:true};
  const bytes=nativeClipboardBytes.get(item);
  if(!bytes)throw new Error('Original native PDF is no longer available.');
  const {createNativeAnnotationClipboardCapsule}=await import('@/core/pdf-annotations/nativeAnnotationWriter');
  const {retainNativeClipboardSource}=await import('@/core/pdf-annotations/nativeClipboardSource');
  const source=prior?{...item,pageNumber:prior.pageNumber,id:prior.nativeName,data:{...item.data,nativeOriginalName:prior.nativeName}}:item;
  const capsule=await createNativeAnnotationClipboardCapsule(bytes,source);
  const backing=await retainNativeClipboardSource(capsule.bytes);
  return {source:{assetId:backing.assetId,pageNumber:1,nativeName:capsule.model.data.nativeOriginalName??capsule.model.id,requiresSource:true},
    model:capsule.model,persistent:backing.persistent};
}

function markupNeedsStableClipboardPage(annotation: PdfAnnotation): boolean {
  return ['highlight', 'underline', 'strikeout', 'squiggly', 'redaction'].includes(annotation.type)
    && (annotation.data.nativeMarkupDraft !== undefined || Boolean(annotation.data.nativeMarkupRotationSourceHash
      || annotation.data.nativeOriginalName || annotation.data.nativeSourceRef || annotation.data.nativeCopySource));
}

/** Only standalone app geometry/text can be copied to a different PDF.
 * Native appearance references, imported resources and engineering identities
 * must remain attached to their source until a portable adapter exists. */
function portableAnnotation(annotation: PdfAnnotation): boolean {
  const types = ['textbox','callout','shape-rect','shape-ellipse','shape-polygon','shape-cloud','line','arrow','ink','sticky-note','comment'];
  const data = annotation.data;
  if (data.isPipeRun || data.isDimension || data.importedFromPdfVector || data.importedFromRasterTrace
    || data.nativeIdentityAmbiguous || data.nativeInterop?.richText || data.review?.replies.length) return false;
  // The source reader verifies generated stamp and markup artwork against
  // the native PDF. Recreate a new independent object, never a foreign AP.
  if (annotation.type==='stamp') return !data.stampImageDataUrl&&!data.restraintType&&!data.componentType
    && (data.nativeStampAppearanceKind==='generated'
      || (!data.hasCustomAppearance&&!data.nativeSourceRef&&!data.nativeOriginalName&&!data.nativeCopySource?.requiresSource
        &&data.nativeStampAppearanceKind!=='imported'));
  if (['highlight','underline','strikeout','squiggly'].includes(annotation.type)) {
    const quads=data.textMarkupQuads;
    if(!quads||quads.length<8||quads.length%8||!quads.every(Number.isFinite))return false;
    const draft=data.nativeMarkupDraft;
    return Boolean((draft&&!data.nativeSourceRef&&!data.nativeOriginalName&&!data.nativeMarkupRotationSourceHash
      && !data.nativeCopySource?.requiresSource&&[0,90,180,270].includes(draft.basisRotation)
      &&Number.isInteger(draft.turns)&&draft.turns>=0&&draft.turns<=3)
      || (data.nativeMarkupGeneratedAppearance&&data.nativeMarkupRotationSourceHash&&!data.nativeCopySource?.requiresSource));
  }
  if(data.hasCustomAppearance)return false;
  // Verified generated rectangle/ellipse artwork can be regenerated by the
  // native writer rather than transporting the source PDF's object graph.
  if ((annotation.type === 'shape-rect' || annotation.type === 'shape-ellipse')
    && data.nativeBoxShapeGenerated === true && data.nativeBoxShapeSourceHash
    && !data.nativeCopySource?.requiresSource) return true;
  return types.includes(annotation.type)
    && !Object.entries(data).some(([key,value]) => key.startsWith('native') && value !== undefined && value !== null && value !== false);
}

function detachPortableNativeData(data: AnnotationData): AnnotationData {
  // New object in a different PDF: no native references, source claims,
  // provenance or cached native AP coordinates may reach the destination.
  return Object.fromEntries(Object.entries(data).filter(([key]) => !key.startsWith('native')&&key!=='hasCustomAppearance')) as AnnotationData;
}

function sourceClipboardRotation(snapshot: string|null, pageNumber:number): number|undefined {
  if(!snapshot)return undefined;
  try {
    const rotation=JSON.parse(snapshot)[pageNumber-1]?.[1];
    return [0,90,180,270].includes(rotation)?rotation:undefined;
  }catch{return undefined;}
}

function recreatePortableOrientation(annotation:PdfAnnotation, data:AnnotationData, sourceRotation:number, targetRotation:number):void{
  const original=annotation.data;
  const normalize=(angle:number)=>((angle%360)+360)%360;
  if(annotation.type==='stamp'){
    data.nativeStampBasisRotation=normalize((original.nativeStampBasisRotation??sourceRotation)+targetRotation-sourceRotation);
  }else if(original.nativeMarkupDraft){
    const draft=original.nativeMarkupDraft;
    data.nativeMarkupDraft={basisRotation:normalize(draft.basisRotation+targetRotation-sourceRotation),turns:draft.turns};
  }else if(original.nativeMarkupGeneratedAppearance&&original.nativeMarkupRotationSourceHash){
    const angle=normalize(sourceRotation+((original.nativeMarkupPreviewOffset??0)+(original.nativeMarkupTurn?.turns??0))*90);
    data.nativeMarkupDraft={basisRotation:targetRotation,turns:angle/90};
  }else if(original.nativeBoxShapeGenerated){
    const turns=((original.nativeBoxShapeGeneratedOrientation??0)+(original.nativeBoxShapeTurn?.turns??0))%4;
    if(turns)data.nativeBoxShapeTurn={turns};
  }
}

function clipboardPageSnapshot(graph: PageGraph<PageNode> | null): string | null {
  if (!graph || !graph.pages.length) return null;
  const ids = new Set<string>();
  const pages: Array<[string, number, number, number]> = [];
  for (const [index, page] of graph.pages.entries()) {
    if (!page.pageId || ids.has(page.pageId) || page.currentIndex !== index
      || ![0, 90, 180, 270].includes(page.rotation)
      || !Number.isFinite(page.width) || page.width <= 0 || !Number.isFinite(page.height) || page.height <= 0) return null;
    ids.add(page.pageId);
    pages.push([page.pageId, page.rotation, page.width, page.height]);
  }
  return JSON.stringify(pages);
}

type AnnotationUpdates = Array<{ id: string; data: Partial<PdfAnnotation> }>;

interface AnnotationActions {
  addAnnotation: (annotation: PdfAnnotation) => Promise<boolean>;
  addManyAnnotations: (annotations: PdfAnnotation[], historyLabel?: string) => Promise<boolean>;
  replaceAnnotations: (removeIds: string[], insertBatch: PdfAnnotation[], historyLabel?: string) => void;
  updateAnnotation: (id: string, data: Partial<PdfAnnotation>) => void | Promise<void>;
  updateManyAnnotations: (updates: AnnotationUpdates) => Promise<boolean>;
  applyScaleCalibration: (
    page: number | 'all',
    calibration: ScaleCalibration,
    buildUpdates: (state: Pick<AnnotationState, 'annotations' | 'pageCalibrations'>) => AnnotationUpdates,
  ) => Promise<boolean>;
  deleteAnnotation: (id: string) => void;
  deleteSelection: () => void;
  setActiveAnnotationId: (id: string | null) => void;
  setSelection: (ids: string[]) => void;
  toggleSelection: (id: string) => void;
  clearSelection: () => void;
  setAnnotations: (annotations: PdfAnnotation[], pageCalibrations?: AnnotationState['pageCalibrations']) => void;
  applyPageRemap: (annotations: PdfAnnotation[]) => void;
  copySelection: () => void;
  pasteClipboard: (targetPage?: number) => void;
  duplicateSelection: () => void;
  nudgeSelectedAnnotations: (dx: number, dy: number) => void;
  alignSelection: (mode: AlignMode) => void;
  distributeSelection: (mode: DistributeMode) => void;
  setReviewStatusForSelection: (status: ReviewStatus) => void;
  setReviewStatus: (id: string, status: ReviewStatus) => void;
  addReviewReply: (id: string, content: string, author?: string) => void;
  updateReviewReply: (id: string, replyId: string, content: string) => void;
  deleteReviewReply: (id: string, replyId: string) => void;
  toggleLockSelection: () => void;
  updateStyleForSelection: (stylePatch: Partial<AnnotationStyle> & Partial<AnnotationData>) => Promise<boolean>;
  applyAppearancePatches: (updates: readonly AppearanceUpdate[], historyLabel?: string) => Promise<boolean>;
  applyAppearanceBatch: (updates: readonly AppearanceUpdate[], historyLabel?: string) => Promise<AnnotationBatchResult>;
  transformSelection: (transform: AnnotationGroupTransform) => Promise<AnnotationBatchResult>;
  setPageCalibration: (pageNumber: number, calibration: ScaleCalibration) => void;
  setAllPagesCalibration: (calibration: ScaleCalibration) => void;
  getPageCalibration: (pageNumber: number) => ScaleCalibration;
}

function createAnnotationTransactionInput(
  state: AnnotationState,
  nextAnnotations: PdfAnnotation[],
  label = 'Edit annotations',
  nextTombstones: NativeDeletionTombstone[] = state.nativeDeletionTombstones,
  nextCalibrations: AnnotationState['pageCalibrations'] = state.pageCalibrations,
): RecordStateTransactionInput | null {
  const session = useSessionStore.getState();
  const hasDurableRevision = Boolean(
    session.revisionStoreId
    && session.activeRevisionId,
  );
  if (
    !session.documentKey
    || (!hasDurableRevision && !session.workingBytes)
  ) {
    return null;
  }

  const writer = useWriterV2Store.getState();
  const nextById = new Map(
    nextAnnotations.map((annotation) => [
      annotation.id,
      annotation,
    ]),
  );
  const currentById = new Map(
    state.annotations.map((annotation) => [
      annotation.id,
      annotation,
    ]),
  );
  const annotationIds = Array.from(
    new Set([
      ...state.annotations
        .filter((annotation) =>
          !nextById.has(annotation.id)
          || nextById.get(annotation.id)
            !== annotation
        )
        .map((annotation) => annotation.id),
      ...nextAnnotations
        .filter((annotation) =>
          !currentById.has(annotation.id)
          || currentById.get(annotation.id)
            !== annotation
        )
        .map((annotation) => annotation.id),
    ]),
  );

  return {
    command: materializePdfCommand(
      {
        type: 'ANNOTATION_CHANGE',
        payload: {
          action: label,
          annotationIds,
        },
      },
      'annotation-store',
      session.documentKey,
      // One explicit Delete command may own several native objects. Keep its
      // immutable ID in the durable history instead of minting an unrelated
      // history ID that cannot attest deletion provenance after recovery.
      (() => {
        const existing = new Set(state.nativeDeletionTombstones.map((item) => item.commandId));
        const newCommand = nextTombstones.find((item) => !existing.has(item.commandId));
        return newCommand ? { id: newCommand.commandId } : undefined;
      })(),
    ),
    label,
    before: {
      annotations: state.annotations,
      pageCalibrations: state.pageCalibrations,
      nativeDeletionTombstones: state.nativeDeletionTombstones,
      writer: writerHistoryState(writer),
    },
    after: {
      annotations: nextAnnotations,
      pageCalibrations: nextCalibrations,
      nativeDeletionTombstones: nextTombstones,
      writer: writerHistoryState(writer),
    },
  };
}

function recordAnnotationMutation(
  state: AnnotationState,
  nextAnnotations: PdfAnnotation[],
  label = 'Edit annotations',
  nextTombstones: NativeDeletionTombstone[] = state.nativeDeletionTombstones,
  nextCalibrations: AnnotationState['pageCalibrations'] = state.pageCalibrations,
): void {
  const input = createAnnotationTransactionInput(
    state,
    nextAnnotations,
    label,
    nextTombstones,
    nextCalibrations,
  );
  if (input) recordStateTransaction(input);
}

function normalizeIds(ids: string[], annotations: PdfAnnotation[]): string[] {
  const allowed = new Set(annotations.map((annotation) => annotation.id));
  return Array.from(new Set(ids)).filter((id) => allowed.has(id));
}

function markAnnotationDirty(): void {
  useSessionStore.getState().setDirty(true);
}

function selectedAnnotations(
  annotations: PdfAnnotation[],
  ids: string[],
): PdfAnnotation[] {
  const idSet = new Set(ids);
  return annotations.filter((annotation) => idSet.has(annotation.id));
}

function dropRestoredNativeDeletionCommands(
  tombstones: NativeDeletionTombstone[],
  annotations: readonly PdfAnnotation[],
): NativeDeletionTombstone[] {
  const restored = new Set(annotations
    .filter((item) => item.data.nativeSourceRef && !item.data.nativeCopySource)
    .map((item) => JSON.stringify([item.pageNumber, item.data.nativeSourceRef])));
  return tombstones.some((item) => restored.has(JSON.stringify([item.pageNumber, item.sourceRef])))
    ? tombstones.filter((item) => !restored.has(JSON.stringify([item.pageNumber, item.sourceRef])))
    : tombstones;
}

function annotationSnapshot(
  state: AnnotationState,
  nextAnnotations: PdfAnnotation[],
  nextSelectedIds?: string[],
  nextActiveId?: string | null,
) {
  const anchoredAnnotations =
    normalizeAnnotationPageAnchors(
      nextAnnotations,
      useSessionStore.getState().pageGraph,
    );

  const selected = normalizeIds(nextSelectedIds ?? state.selectedAnnotationIds, anchoredAnnotations);
  const active = nextActiveId === undefined ? state.activeAnnotationId : nextActiveId;
  return {
    annotations: anchoredAnnotations,
    // Undo / restored source roots revoke the deletion command. A later cache
    // omission must not revive an already undone deletion.
    nativeDeletionTombstones: dropRestoredNativeDeletionCommands(
      state.nativeDeletionTombstones, anchoredAnnotations,
    ),
    selectedAnnotationIds: selected,
    activeAnnotationId: active && selected.includes(active) ? active : selected[0] ?? null,
  };
}

// Preserve already imported records verbatim; reject a mutation only if it
// introduces/increases an ambiguous identity. Do not silently deduplicate.
function introducesDuplicateAnnotationId(
  before: readonly PdfAnnotation[],
  after: readonly PdfAnnotation[],
): boolean {
  const counts = (items: readonly PdfAnnotation[]) => {
    const result = new Map<string, number>();
    for (const item of items) result.set(item.id, (result.get(item.id) ?? 0) + 1);
    return result;
  };
  const previous = counts(before);
  for (const [id, count] of counts(after)) {
    if (count > Math.max(1, previous.get(id) ?? 0)) return true;
  }
  return false;
}

type AnnotationStore =
  AnnotationState & AnnotationActions;

type AnnotationMutationDeriver = (
  state: AnnotationStore,
) =>
  | Partial<AnnotationState>
  | AnnotationStore
  | null;

function usesDurableAnnotationHistory(): boolean {
  const session = useSessionStore.getState();
  return Boolean(
    session.documentKey
    && session.revisionStoreId
    && session.activeRevisionId
    && session.historyJournalStoreId
    && session.historyJournalId,
  );
}

function annotationStateSnapshot(
  state: AnnotationState,
): AnnotationState {
  return {
    annotations: [...state.annotations],
    hydratedDocumentKey: state.hydratedDocumentKey,
    nativeIntegrity: state.nativeIntegrity,
    nativeDeletionTombstones: [...state.nativeDeletionTombstones],
    activeAnnotationId: state.activeAnnotationId,
    selectedAnnotationIds: [
      ...state.selectedAnnotationIds,
    ],
    clipboard: [...state.clipboard],
    clipboardDocumentKey: state.clipboardDocumentKey,
    clipboardPageSnapshot: state.clipboardPageSnapshot,
    pageCalibrations: { ...state.pageCalibrations },
  };
}

function patchAnnotations(state: AnnotationState, updates: AnnotationUpdates, outcomes?: Map<string, AnnotationBatchItemResult>) {
  const patchMap = new Map(updates.map((entry) => [entry.id, entry.data]));
  const session = useSessionStore.getState();
  const nextAnnotations = state.annotations.map((annotation) => {
    const patch = patchMap.get(annotation.id);
    if (!patch) return annotation;

    try {
    const guardedPatch = guardNativeInteropAnnotationPatch(annotation, patch);
    if (Object.keys(guardedPatch).length === 0) return annotation;

    const updated = withNativeEditProvenance(
      annotation,
      markNativeAppearanceDirty(annotation, {
        ...annotation,
        ...guardedPatch,
        data: guardedPatch.rect
          ? remapAnnotationGeometry(annotation, guardedPatch.rect, guardedPatch.data ?? annotation.data)
          : guardedPatch.data ?? annotation.data,
        updatedAt: Date.now(),
      }),
      session.documentKey,
      uuidv4(),
    );

    const result = typeof guardedPatch.pageNumber === 'number' && guardedPatch.pageId === undefined
      ? annotationForTargetPage(updated, session.pageGraph, guardedPatch.pageNumber)
      : updated;
    outcomes?.set(annotation.id,{id:annotation.id,status:'changed'});
    return result;
    } catch (cause) {
      if (!outcomes) throw cause;
      outcomes.set(annotation.id,{id:annotation.id,status:'unresolved',reason:String(cause)});
      return annotation;
    }
  });

  if (nextAnnotations.every((annotation, index) => annotation === state.annotations[index])) {
    return null;
  }
  return annotationSnapshot(state, nextAnnotations);
}

function withPageCalibration(
  current: AnnotationState['pageCalibrations'],
  page: number | 'all',
  calibration: ScaleCalibration,
): AnnotationState['pageCalibrations'] {
  if (page !== 'all') return { ...current, [page]: calibration };
  const { pageGraph, pageCount } = useSessionStore.getState();
  const count = pageGraph?.pages.length || pageCount || 1;
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [index + 1, calibration]));
}

function cloneAnnotationData(
  annotation: PdfAnnotation,
  now: number,
  offset: { x: number; y: number },
): AnnotationData {
  const cleanData: AnnotationData = { ...annotation.data };
  // A copied or duplicated annotation is a fresh user-owned annotation.
  // It must not carry read-only interop locks from source document parsing.
  delete cleanData.nativeInterop;
  cleanData.nativeCopySource = annotation.data.nativeCopySource ?? {
    pageNumber: annotation.pageNumber,
    nativeName: annotation.data.nativeOriginalName ?? annotation.id,
    ...(annotation.data.nativeIdentityAmbiguous ? { ambiguous: true } : {}),
    ...((annotation.data.nativeInterop?.richText || annotation.data.hasCustomAppearance) ? { requiresSource: true } : {}),
  };
  delete cleanData.nativeOriginalName;
  delete cleanData.nativeIdentityAmbiguous;
  delete cleanData.nativeDeletedReplyIds;

  // Deep clone review thread with fresh unique IDs and remapped parent references
  if (cleanData.review?.replies && cleanData.review.replies.length > 0) {
    const idMap = new Map<string, string>();
    cleanData.review.replies.forEach((reply) => {
      idMap.set(reply.id, uuidv4());
    });

    const clonedReplies: ReviewReply[] = cleanData.review.replies.map((reply) => {
      const clonedReply: ReviewReply = {
        ...reply,
        id: idMap.get(reply.id) ?? uuidv4(),
        nativeCopySourceId: reply.nativeCopySourceId ?? reply.id,
      };
      if (reply.parentReplyId && idMap.has(reply.parentReplyId)) {
        clonedReply.parentReplyId = idMap.get(reply.parentReplyId);
      }
      delete clonedReply.nativeInterop;
      return clonedReply;
    });

    cleanData.review = {
      ...cleanData.review,
      replies: clonedReplies,
      updatedAt: now,
    };
  }

  // All callout branches use the same page-space translation.
  Object.assign(cleanData,translateCalloutLeaderData(cleanData,offset.x,offset.y));
  delete cleanData.nativeEditProvenance;
  return structuredClone(remapAnnotationGeometry(annotation, {
    ...annotation.rect,
    x: annotation.rect.x + offset.x,
    y: annotation.rect.y + offset.y,
  }, cleanData));
}

/**
 * Only explicit user deletion actions can produce native tombstones. A bad
 * page anchor or unverified import blocks the action instead of discarding
 * the underlying PDF object. Undo/redo retain the original command ID, while
 * the writer considers it only when the native object is absent.
 */
function explicitNativeDeletionCommands(
  state: AnnotationState,
  removed: readonly PdfAnnotation[],
): NativeDeletionTombstone[] | null {
  const session = useSessionStore.getState();
  const native = removed.filter((item) => item.data.nativeSourceRef && !item.data.nativeCopySource);
  if (!native.length) return state.nativeDeletionTombstones;
  if (state.nativeIntegrity.status !== 'COMPLETE'
    || state.nativeIntegrity.documentKey !== session.documentKey) {
    logError('annotation', 'Native deletion blocked: source integrity is not verified');
    useToastStore.getState().addToast({
      type: 'error', title: 'Native deletion unavailable',
      message: 'Complete annotation import verification before deleting native PDF objects.',
    });
    return null;
  }
  const commandId = uuidv4();
  const additions = native.map((annotation) => createNativeDeletionTombstone(
    annotation,
    session.documentKey,
    annotation.pageId ?? session.pageGraph?.pages[annotation.pageNumber - 1]?.pageId,
    commandId,
  ));
  if (additions.some((item) => item === null)) {
    logError('annotation', 'Native deletion blocked: source page identity unavailable');
    return null;
  }
  const indexed = new Map(state.nativeDeletionTombstones.map((item) => [
    JSON.stringify([item.pageNumber, item.sourceRef]), item,
  ]));
  for (const item of additions) if (item) {
    indexed.set(JSON.stringify([item.pageNumber, item.sourceRef]), item);
  }
  return [...indexed.values()];
}

export const useAnnotationStore =
  create<AnnotationStore>((set, get) => {
    const runMutation = (
      derive: AnnotationMutationDeriver,
      label = 'Edit annotations',
    ): Promise<boolean> => {
      const loadPending = (state: AnnotationState) => isNativeAnnotationLoadPending(
        state.nativeIntegrity,
        useSessionStore.getState().documentKey,
      );
      // Reject the intent now, not later: a click made during import must not
      // turn into a queued edit after a different model becomes authoritative.
      if (loadPending(get())) return Promise.resolve(false);

      if (!usesDurableAnnotationHistory()) {
        let changed = false;
        set((state) => {
          const next = derive(state);
          if (!next || next === state) return state;

          const nextAnnotations =
            next.annotations ?? state.annotations;
          if (introducesDuplicateAnnotationId(state.annotations, nextAnnotations)) {
            logError('annotation', 'Duplicate annotation identity rejected', { label });
            return state;
          }
          markAnnotationDirty();
          recordAnnotationMutation(
            state,
            nextAnnotations,
            label,
            next.nativeDeletionTombstones ?? state.nativeDeletionTombstones,
            next.pageCalibrations,
          );
          useThumbnailRevisionStore.getState().bumpAllPageRevisions();
          changed = true;
          return next;
        });
        return Promise.resolve(changed);
      }

      return commitDurableStateMutation(() => {
        const state = get();
        if (loadPending(state)) return null;
        const next = derive(state);
        if (!next || next === state) return null;

        const nextAnnotations =
          next.annotations ?? state.annotations;
        if (introducesDuplicateAnnotationId(state.annotations, nextAnnotations)) {
          logError('annotation', 'Duplicate annotation identity rejected', { label });
          return null;
        }
        const transaction =
          createAnnotationTransactionInput(
            state,
            nextAnnotations,
            label,
            next.nativeDeletionTombstones ?? state.nativeDeletionTombstones,
            next.pageCalibrations,
          );
        if (!transaction) return null;

        const beforeState =
          annotationStateSnapshot(state);

        let applied = false;
        return {
          ...transaction,
          recoverJournalWrite: true,
          apply: () => {
            const current = get();
            if (loadPending(current) || current.annotations !== state.annotations
              || current.nativeIntegrity !== state.nativeIntegrity) {
              throw new Error('The annotation source changed during edit preparation. Retry the edit.');
            }
            applied = true;
            set(next);
            markAnnotationDirty();
            useThumbnailRevisionStore.getState().bumpAllPageRevisions();
          },
          rollback: () => {
            if (applied) set(beforeState);
          },
        };
      }).catch((error) => {
        logError(
          'annotation',
          'Durable annotation mutation failed',
          { error: String(error), label },
        );
        return false;
      });
    };

    return {
  annotations: [],
  hydratedDocumentKey: null,
  nativeIntegrity: { status: 'LOADING', documentKey: null },
  nativeDeletionTombstones: [],
  activeAnnotationId: null,
  selectedAnnotationIds: [],
  clipboard: [],
  clipboardDocumentKey: null,
  clipboardPageSnapshot: null,
  pageCalibrations: {},

  addAnnotation: (annotation) =>
    runMutation((state) => {
      const graph = useSessionStore.getState().pageGraph;
      if (graph && (
        !Number.isInteger(annotation.pageNumber)
        || annotation.pageNumber < 1
        || annotation.pageNumber > graph.pages.length
        || (annotation.pageId !== undefined
          && graph.pages[annotation.pageNumber - 1]?.pageId !== annotation.pageId)
      )) {
        logError('annotation', 'Invalid or stale annotation page anchor rejected', {
          annotationId: annotation.id,
        });
        return state;
      }
      const normalizedAnnotation = annotationForTargetPage(
        normalizeAnnotationReview(annotation),
        useSessionStore.getState().pageGraph,
        annotation.pageNumber,
      );
      return annotationSnapshot(
        state,
        [...state.annotations, normalizedAnnotation],
        [normalizedAnnotation.id],
        normalizedAnnotation.id,
      );
    }),

  addManyAnnotations: (batch, historyLabel = 'Import annotations') =>
    runMutation((state) => {
      if (batch.length === 0) return state;
      const graph = useSessionStore.getState().pageGraph;
      const normalizedBatch: PdfAnnotation[] = [];

      for (const annotation of batch) {
        if (
          graph &&
          (!Number.isInteger(annotation.pageNumber) ||
            annotation.pageNumber < 1 ||
            annotation.pageNumber > graph.pages.length ||
            (annotation.pageId !== undefined &&
              graph.pages[annotation.pageNumber - 1]?.pageId !== annotation.pageId))
        ) {
          logError('annotation', 'Invalid or stale batch annotation page anchor rejected', {
            annotationId: annotation.id,
          });
          continue;
        }
        normalizedBatch.push(
          annotationForTargetPage(
            normalizeAnnotationReview(annotation),
            graph,
            annotation.pageNumber,
          ),
        );
      }

      if (normalizedBatch.length === 0) return state;
      const addedIds = normalizedBatch.map((a) => a.id);
      return annotationSnapshot(
        state,
        [...state.annotations, ...normalizedBatch],
        addedIds,
        addedIds[0] ?? null,
      );
    }, historyLabel),

  replaceAnnotations: (removeIds, insertBatch, historyLabel = 'Replace annotations') =>
    runMutation((state) => {
      const removeSet = new Set(removeIds);
      const removed = state.annotations.filter((a) => removeSet.has(a.id));
      if (removed.some((a) => a.data.locked === true)) return state;
      const tombstones = removed.length > 0 ? explicitNativeDeletionCommands(state, removed) : state.nativeDeletionTombstones;
      if (!tombstones) return state;

      const graph = useSessionStore.getState().pageGraph;
      const normalizedInsert = insertBatch.map((annotation) =>
        annotationForTargetPage(
          normalizeAnnotationReview(annotation),
          graph,
          annotation.pageNumber,
        ),
      );
      const kept = state.annotations.filter((a) => !removeSet.has(a.id));
      const nextAnnotations = [...kept, ...normalizedInsert];
      const nextSelectedIds = normalizedInsert.map((a) => a.id);
      return {
        ...annotationSnapshot(state, nextAnnotations, nextSelectedIds, nextSelectedIds[0] ?? null),
        nativeDeletionTombstones: tombstones,
      };
    }, historyLabel),

  updateAnnotation: (id, data) =>
    runMutation((state) => {
      const nextAnnotations = state.annotations.map((annotation) => {
        if (annotation.id !== id) return annotation;

        const guardedPatch = guardNativeInteropAnnotationPatch(
          annotation,
          data,
        );
        if (Object.keys(guardedPatch).length === 0) {
          return annotation;
        }

        const updated: PdfAnnotation = withNativeEditProvenance(
          annotation,
          markNativeAppearanceDirty(annotation, {
            ...annotation,
            ...guardedPatch,
            data: guardedPatch.rect
              ? remapAnnotationGeometry(annotation, guardedPatch.rect, guardedPatch.data ?? annotation.data)
              : guardedPatch.data ?? annotation.data,
            updatedAt: Date.now(),
          }),
          useSessionStore.getState().documentKey,
          uuidv4(),
        );

        return (
          typeof guardedPatch.pageNumber === 'number'
          && guardedPatch.pageId === undefined
        )
          ? annotationForTargetPage(
              updated,
              useSessionStore.getState().pageGraph,
              guardedPatch.pageNumber,
            )
          : updated;
      });

      if (
        nextAnnotations.every(
          (annotation, index) => annotation === state.annotations[index],
        )
      ) {
        return state;
      }

      return annotationSnapshot(state, nextAnnotations);
    }).then(() => undefined),

  updateManyAnnotations: (updates) =>
    runMutation((state) => patchAnnotations(state, updates)),

  applyScaleCalibration: (page, calibration, buildUpdates) =>
    runMutation((state) => ({
      ...patchAnnotations(state, buildUpdates(state)),
      pageCalibrations: withPageCalibration(state.pageCalibrations, page, calibration),
    }), 'Calibrate drawing scale'),

  deleteAnnotation: (id) =>
    runMutation((state) => {
      const removed = state.annotations.filter((annotation) => annotation.id === id);
      if (!removed.length || removed[0].data.locked === true) return state;
      const tombstones = explicitNativeDeletionCommands(state, removed);
      if (!tombstones) return state;
      const nextAnnotations = state.annotations.filter((annotation) => annotation.id !== id);
      const nextSelectedIds = state.selectedAnnotationIds.filter((value) => value !== id);
      const nextActiveId =
        state.activeAnnotationId === id ? nextSelectedIds[0] ?? null : state.activeAnnotationId;

      return {
        ...annotationSnapshot(state, nextAnnotations, nextSelectedIds, nextActiveId),
        nativeDeletionTombstones: tombstones,
      };
    }, 'Delete annotations'),

  deleteSelection: () => {
    const targetIds = [...get().selectedAnnotationIds];
    runMutation((state) => {
      if (!targetIds.length) return state;
      const selectedSet = new Set(targetIds);
      const removed = state.annotations.filter(
        (annotation) => selectedSet.has(annotation.id) && annotation.data.locked !== true,
      );
      if (!removed.length) return state;
      const tombstones = explicitNativeDeletionCommands(state, removed);
      if (!tombstones) return state;
      const removedSet = new Set(removed.map((a) => a.id));
      const nextAnnotations = state.annotations.filter(
        (annotation) => !removedSet.has(annotation.id),
      );
      const remainingSelected = state.selectedAnnotationIds.filter((id) => !removedSet.has(id));
      const nextActiveId = remainingSelected[0] ?? null;
      return {
        ...annotationSnapshot(state, nextAnnotations, remainingSelected, nextActiveId),
        nativeDeletionTombstones: tombstones,
      };
    }, 'Delete annotations');
  },
  setActiveAnnotationId: (id) =>
    set((state) => {
      if (!id) return { activeAnnotationId: null, selectedAnnotationIds: [] };
      if (!state.annotations.some(a => a.id === id)) return state;
      return {
        activeAnnotationId: id,
        selectedAnnotationIds: state.selectedAnnotationIds.includes(id)
          ? state.selectedAnnotationIds : [id],
      };
    }),

  setSelection: (ids) =>
    set((state) => {
      const normalized = normalizeIds(ids, state.annotations);
      return {
        selectedAnnotationIds: normalized,
        activeAnnotationId: normalized[0] ?? null,
      };
    }),

  toggleSelection: (id) =>
    set((state) => {
      if (!state.annotations.some(a => a.id === id)) return state;
      const exists = state.selectedAnnotationIds.includes(id);
      const next = exists
        ? state.selectedAnnotationIds.filter((value) => value !== id)
        : [...state.selectedAnnotationIds, id];

      return {
        selectedAnnotationIds: next,
        activeAnnotationId: next.includes(state.activeAnnotationId ?? '') ? state.activeAnnotationId : next[0] ?? null,
      };
    }),

  clearSelection: () =>
    set({
      selectedAnnotationIds: [],
      activeAnnotationId: null,
    }),

  setAnnotations: (annotations, pageCalibrations) =>
    set((state) => {
      const normalized = normalizeAnnotationPageAnchors(
        normalizeAnnotationReviews(annotations),
        useSessionStore.getState().pageGraph,
      );
      return {
        annotations: normalized,
        pageCalibrations: pageCalibrations ?? state.pageCalibrations,
        nativeDeletionTombstones: dropRestoredNativeDeletionCommands(
          state.nativeDeletionTombstones, normalized,
        ),
        selectedAnnotationIds: [],
        activeAnnotationId: null,
      };
    }),

  applyPageRemap: (annotations) =>
    runMutation((state) =>
      annotationSnapshot(
        state,
        annotations,
        [],
        null,
      )
    ),

  copySelection: () =>
    set((state) => {
      const ids =
        state.selectedAnnotationIds.length > 0
          ? state.selectedAnnotationIds
          : state.activeAnnotationId
          ? [state.activeAnnotationId]
          : [];

      if (!ids.length) return state;
      const copied = selectedAnnotations(state.annotations, ids).map(
        (annotation) => structuredClone(annotation),
      );

      const session = useSessionStore.getState();
      if(session.workingBytes&&!session.isEncryptedSource){
        for(const item of copied)if(!portableAnnotation(item)&&!item.data.nativeIdentityAmbiguous
          &&(item.data.nativeSourceRef||item.data.nativeCopySource?.requiresSource)){
          nativeClipboardBytes.set(item,session.workingBytes);
        }
      }
      return { clipboard: copied, clipboardDocumentKey: session.documentKey,
        clipboardPageSnapshot: clipboardPageSnapshot(session.pageGraph) };
    }),

  pasteClipboard: (targetPage) => {
    const current = get();
    const session = useSessionStore.getState();
    const documentChanged = current.clipboardDocumentKey !== session.documentKey;
    const currentSnapshot = clipboardPageSnapshot(session.pageGraph);
    const generation = getDocumentSessionGeneration();
    const applyPrepared=(external:Map<string,ExternalClipboardOrigin>)=>{
    if(generation!==getDocumentSessionGeneration()||useSessionStore.getState().documentKey!==session.documentKey)return;
    const sourceClipboard = current.clipboard.filter(annotation => {
      // Native references must remain bound to their source revision.
      const destination = targetPage ?? annotation.pageNumber;
      const pageCount = session.pageGraph?.pages.length ?? 0;
      if (documentChanged) return Boolean(session.documentKey && current.clipboardPageSnapshot && (portableAnnotation(annotation)||external.has(annotation.id))
        && Number.isInteger(destination) && destination >= 1 && destination <= pageCount
        && session.pageGraph?.pages[destination-1]?.documentKey===session.documentKey
        && sourceClipboardRotation(current.clipboardPageSnapshot,annotation.pageNumber)!==undefined);
      if (pageCount && (!Number.isInteger(destination) || destination < 1 || destination > pageCount)) return false;
      // Ordinary native copies are resolved against the actual PDF by the
      // existing native writer, not by an optional UI PageGraph. Only text
      // markup's rotation basis needs the specific snapshot comparison.
      if (!markupNeedsStableClipboardPage(annotation)) return true;
      return Boolean(session.documentKey && current.clipboardPageSnapshot
        && current.clipboardPageSnapshot === currentSnapshot
        && Number.isInteger(destination) && destination >= 1 && destination <= pageCount
        && Number.isInteger(annotation.pageNumber) && annotation.pageNumber >= 1 && annotation.pageNumber <= pageCount);
    }).map(annotation => structuredClone(annotation));
    const skipped = current.clipboard.length - sourceClipboard.length;
    if (skipped) useToastStore.getState().addToast({ type: 'info', title: sourceClipboard.length ? 'Clipboard items retained' : 'Copy markup again',
      message: `${skipped} item(s) require their original document or page layout. Compatible items will be pasted; the complete clipboard remains available.`, duration: 6000 });
    if (!sourceClipboard.length) return;
    if([...external.values()].some(item=>!item.persistent))useToastStore.getState().addToast({type:'info',title:'Native clipboard retained in this session',message:'Independent resource storage is unavailable. Save an editable PDF copy before closing.',duration:12000});

    runMutation((state) => {
      if (generation !== getDocumentSessionGeneration()
        || useSessionStore.getState().documentKey !== session.documentKey) return state;

      const now = Date.now();
      const targetGraph = useSessionStore.getState().pageGraph;
      const pasted = sourceClipboard.flatMap(
        (annotation) => {
          try {
          const offsetX = 18;
          const offsetY = 18;
          const clonedData = cloneAnnotationData(annotation, now, { x: offsetX, y: offsetY });
          const origin=external.get(annotation.id);
          const data = documentChanged&&!origin ? detachPortableNativeData(clonedData) : clonedData;
          if(origin){
            data.nativeCopySource=origin.source;
            delete data.nativeSourceRef;
            delete data.nativeOriginalName;
            if(origin.model){
              data.nativeAppearanceRef=origin.model.data.nativeAppearanceRef;
              // Reader-derived capsule references, not foreign object numbers.
              data.nativeAppearanceRect=origin.model.data.nativeAppearanceRect;
              data.nativeAppearanceBodyRect=origin.model.data.nativeAppearanceBodyRect;
              data.nativeAppearancePageRotation=origin.model.data.nativeAppearancePageRotation;
            }
          }
          const destination = targetPage ?? annotation.pageNumber;
          const sourceRotation = documentChanged
            ? sourceClipboardRotation(current.clipboardPageSnapshot,annotation.pageNumber)
            : targetGraph?.pages[annotation.pageNumber - 1]?.rotation;
          const targetRotation = targetGraph?.pages[destination - 1]?.rotation;
          if(documentChanged&&!origin&&sourceRotation!==undefined&&targetRotation!==undefined){
            recreatePortableOrientation(annotation,data,sourceRotation,targetRotation);
          }
          if (!documentChanged && annotation.data.nativeMarkupRotationSourceHash && sourceRotation !== undefined && targetRotation !== undefined) {
            const offset = (annotation.data.nativeMarkupPreviewOffset ?? 0) + (sourceRotation - targetRotation) / 90;
            if (Number.isInteger(offset)) data.nativeMarkupPreviewOffset = ((offset % 4) + 4) % 4;
          }
          const draft = annotation.data.nativeMarkupDraft;
          if (!documentChanged && draft && destination !== annotation.pageNumber) {
            const validRotations = sourceRotation !== undefined && targetRotation !== undefined
              && [0, 90, 180, 270].includes(sourceRotation) && [0, 90, 180, 270].includes(targetRotation);
            data.nativeMarkupDraft = { ...draft, basisRotation: validRotations
              ? ((draft.basisRotation + targetRotation! - sourceRotation!) % 360 + 360) % 360 : -1 };
          }
          const basis = annotation.data.nativeStampBasisRotation;
          if (!documentChanged && annotation.type === 'stamp' && annotation.data.nativeStampAppearanceKind !== 'imported'
            && typeof basis === 'number' && sourceRotation !== undefined && targetRotation !== undefined) {
            data.nativeStampCopySourceBasisRotation = annotation.data.nativeStampCopySourceBasisRotation ?? basis;
            data.nativeStampBasisRotation = ((basis + targetRotation - sourceRotation) % 360 + 360) % 360;
          }
          return [annotationForTargetPage(
            {
              ...annotation,
              id: uuidv4(),
              pageNumber: destination,
              rect: {
                ...annotation.rect,
                x: annotation.rect.x + offsetX,
                y: annotation.rect.y + offsetY,
              },
              data,
              createdAt: now,
              updatedAt: now,
            },
            targetGraph,
            destination,
          )];
          } catch (cause) {
            logError('annotation','Clipboard item could not be copied; source retained',{id:annotation.id,error:String(cause)});
            return [];
          }
        },
      );
      if (!pasted.length) return state;

      return annotationSnapshot(
        state,
        [...state.annotations, ...pasted],
        pasted.map((annotation) => annotation.id),
        pasted[0]?.id ?? null,
      );
    }, 'Paste annotation group');
    };
    const candidates=documentChanged?current.clipboard.filter(item=>!portableAnnotation(item)&&!item.data.nativeIdentityAmbiguous
      && (item.data.nativeCopySource?.assetId||nativeClipboardBytes.has(item))):[];
    if(!candidates.length){applyPrepared(new Map());return;}
    // A failed resource extraction never discards the remaining clipboard.
    // Process sequentially to avoid parsing multiple large source PDFs at once.
    void (async()=>{
      const origins=new Map<string,ExternalClipboardOrigin>();
      for(const item of candidates){
        if(generation!==getDocumentSessionGeneration())return;
        try{origins.set(item.id,await prepareExternalClipboardOrigin(item));}
        catch(cause){logError('annotation','Native clipboard resource retained without paste',{id:item.id,error:String(cause)});}
      }
      applyPrepared(origins);
    })().catch(cause=>logError('annotation','Native clipboard preparation failed',{error:String(cause)}));
  },

  duplicateSelection: () => {
    const invocationState = get();
    const ids =
      invocationState.selectedAnnotationIds.length > 0
        ? [...invocationState.selectedAnnotationIds]
        : invocationState.activeAnnotationId
        ? [invocationState.activeAnnotationId]
        : [];

    runMutation((state) => {
      if (ids.length === 0) return state;

      const now = Date.now();
      const duplicated = selectedAnnotations(state.annotations, ids).map(
        (annotation) => {
          const offsetX = 20;
          const offsetY = 20;
          return {
            ...annotation,
            id: uuidv4(),
            rect: {
              ...annotation.rect,
              x: annotation.rect.x + offsetX,
              y: annotation.rect.y + offsetY,
            },
            data: cloneAnnotationData(annotation, now, { x: offsetX, y: offsetY }),
            createdAt: now,
            updatedAt: now,
          };
        },
      );

      if (duplicated.length === 0) return state;

      return annotationSnapshot(
        state,
        [...state.annotations, ...duplicated],
        duplicated.map((annotation) => annotation.id),
        duplicated[0]?.id ?? null,
      );
    }, 'Duplicate annotation group');
  },
  nudgeSelectedAnnotations: (dx, dy) => {
    if (dx === 0 && dy === 0) return;
    const invocationState = get();
    const targetIds =
      invocationState.selectedAnnotationIds.length > 0
        ? [...invocationState.selectedAnnotationIds]
        : invocationState.activeAnnotationId
        ? [invocationState.activeAnnotationId]
        : [];

    if (targetIds.length === 0) return;

    runMutation((state) => {
      const selectedSet = new Set(targetIds);
      let anyMoved = false;

      const nextAnnotations = state.annotations.map((annotation) => {
        if (!selectedSet.has(annotation.id)) return annotation;
        if (annotation.data.locked === true) return annotation;

        anyMoved = true;
        const rect = {
          ...annotation.rect,
          x: Math.round((annotation.rect.x + dx) * 100) / 100,
          y: Math.round((annotation.rect.y + dy) * 100) / 100,
        };

        return withNativeEditProvenance(
          annotation,
          markNativeAppearanceDirty(annotation, {
            ...annotation,
            rect,
            data: remapAnnotationGeometry(annotation, rect),
            updatedAt: Date.now(),
          }),
          useSessionStore.getState().documentKey,
          uuidv4(),
        );
      });

      if (!anyMoved) return state;
      return annotationSnapshot(state, nextAnnotations);
    }, 'Nudge annotations');
  },
  alignSelection: (mode) => {
    const targetIds = [
      ...get().selectedAnnotationIds,
    ];
    runMutation((state) => {
      if (targetIds.length < 2) return state;

      const selected = selectedAnnotations(
        state.annotations,
        targetIds,
      );
      const left = Math.min(...selected.map((annotation) => annotation.rect.x));
      const top = Math.min(...selected.map((annotation) => annotation.rect.y));
      const right = Math.max(
        ...selected.map((annotation) => annotation.rect.x + annotation.rect.width),
      );
      const bottom = Math.max(
        ...selected.map((annotation) => annotation.rect.y + annotation.rect.height),
      );
      const centerX = (left + right) / 2;
      const centerY = (top + bottom) / 2;

      const selectedSet = new Set(targetIds);

      const nextAnnotations = state.annotations.map((annotation) => {
        if (!selectedSet.has(annotation.id)) return annotation;
        if (annotation.data.locked === true) return annotation;

        const rect = { ...annotation.rect };
        if (mode === 'left') rect.x = left;
        if (mode === 'right') rect.x = right - rect.width;
        if (mode === 'top') rect.y = top;
        if (mode === 'bottom') rect.y = bottom - rect.height;
        if (mode === 'center-horizontal') rect.x = centerX - rect.width / 2;
        if (mode === 'center-vertical') rect.y = centerY - rect.height / 2;

        return withNativeEditProvenance(
          annotation,
          markNativeAppearanceDirty(annotation, {
            ...annotation,
            rect,
            data: remapAnnotationGeometry(annotation, rect),
            updatedAt: Date.now(),
          }),
          useSessionStore.getState().documentKey,
          uuidv4(),
        );
      });

      return annotationSnapshot(state, nextAnnotations);
    });
  },
  distributeSelection: (mode) => {
    const targetIds = [
      ...get().selectedAnnotationIds,
    ];
    runMutation((state) => {
      if (targetIds.length < 3) return state;

      const selected = selectedAnnotations(
        state.annotations,
        targetIds,
      ).filter(
        (annotation) => annotation.data.locked !== true,
      );
      if (selected.length < 3) return state;

      const sorted =
        mode === 'horizontal'
          ? [...selected].sort((a, b) => a.rect.x - b.rect.x)
          : [...selected].sort((a, b) => a.rect.y - b.rect.y);

      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const middle = sorted.slice(1, -1);

      const totalMiddleSize = middle.reduce(
        (sum, annotation) =>
          sum + (mode === 'horizontal' ? annotation.rect.width : annotation.rect.height),
        0,
      );

      const start =
        mode === 'horizontal'
          ? first.rect.x + first.rect.width
          : first.rect.y + first.rect.height;

      const end = mode === 'horizontal' ? last.rect.x : last.rect.y;
      const gap = middle.length > 0 ? (end - start - totalMiddleSize) / (middle.length + 1) : 0;

      let cursor = start + gap;
      const nextById = new Map<string, PdfAnnotation>();

      for (const annotation of middle) {
        const rect = { ...annotation.rect };
        if (mode === 'horizontal') {
          rect.x = cursor;
          cursor += rect.width + gap;
        } else {
          rect.y = cursor;
          cursor += rect.height + gap;
        }

        nextById.set(annotation.id, withNativeEditProvenance(
          annotation,
          markNativeAppearanceDirty(annotation, {
            ...annotation,
            rect,
            data: remapAnnotationGeometry(annotation, rect),
            updatedAt: Date.now(),
          }),
          useSessionStore.getState().documentKey,
          uuidv4(),
        ));
      }

      const nextAnnotations = state.annotations.map(
        (annotation) => nextById.get(annotation.id) ?? annotation,
      );

      return annotationSnapshot(state, nextAnnotations);
    });
  },
  setReviewStatusForSelection: (status) => {
    const targetIds = [
      ...get().selectedAnnotationIds,
    ];
    runMutation((state) => {
      if (targetIds.length === 0) return state;

      const selectedSet = new Set(targetIds);
      const updatedAt = Date.now();
      const nextAnnotations = state.annotations.map((annotation) =>
        selectedSet.has(annotation.id)
          ? withAnnotationReviewStatus(annotation, status, updatedAt)
          : annotation,
      );

      return annotationSnapshot(state, nextAnnotations);
    });
  },
  setReviewStatus: (id, status) =>
    runMutation((state) => {
      const annotation = state.annotations.find((item) => item.id === id);
      if (!annotation) return state;

      const updatedAt = Date.now();
      const nextAnnotations = state.annotations.map((item) =>
        item.id === id ? withAnnotationReviewStatus(item, status, updatedAt) : item,
      );

      return annotationSnapshot(state, nextAnnotations, state.selectedAnnotationIds, state.activeAnnotationId);
    }),

  addReviewReply: (id, content, author = 'Current User') =>
    runMutation((state) => {
      const trimmed = content.trim();
      if (!trimmed) return state;

      const annotation = state.annotations.find((item) => item.id === id);
      if (!annotation) return state;

      const updatedAt = Date.now();
      const nextAnnotations = state.annotations.map((item) =>
        item.id === id
          ? withAnnotationReviewReply(item, {
              id: uuidv4(),
              author,
              content: trimmed,
              createdAt: updatedAt,
            }, updatedAt)
          : item,
      );

      return annotationSnapshot(state, nextAnnotations, state.selectedAnnotationIds, state.activeAnnotationId);
    }),

  updateReviewReply: (id, replyId, content) =>
    runMutation((state) => {
      const text = content.trim();
      const annotation = state.annotations.find((item) => item.id === id);
      const reply = annotation?.data.review?.replies.find((item) => item.id === replyId);
      if (!text || !annotation || !reply || reply.content === text || !annotation.data.review) return state;
      const now = Date.now();
      const review = { ...annotation.data.review, updatedAt: now, replies: annotation.data.review.replies.map((item) => item.id === replyId ? { ...item, content: text, updatedAt: now } : item) };
      const next = state.annotations.map((item) => item.id === id ? { ...item, updatedAt: now, data: { ...item.data, review } } : item);
      return annotationSnapshot(state, next, state.selectedAnnotationIds, state.activeAnnotationId);
    }),

  deleteReviewReply: (id, replyId) =>
    runMutation((state) => {
      const annotation = state.annotations.find((item) => item.id === id);
      const review = annotation?.data.review;
      const reply = review?.replies.find((item) => item.id === replyId);
      if (!annotation || !review || !reply) return state;
      const now = Date.now();
      const replies = review.replies.filter((item) => item.id !== replyId).map((item) => {
        if (item.parentReplyId !== replyId) return item;
        const rest = { ...item };
        delete rest.parentReplyId;
        return reply.parentReplyId ? { ...rest, parentReplyId: reply.parentReplyId } : rest;
      });
      const nativeDeletedReplyIds = [...new Set([...(annotation.data.nativeDeletedReplyIds ?? []), replyId])];
      const next = state.annotations.map((item) => item.id === id ? {
        ...item, updatedAt: now, data: { ...item.data, nativeDeletedReplyIds, review: { ...review, replies, updatedAt: now } },
      } : item);
      return annotationSnapshot(state, next, state.selectedAnnotationIds, state.activeAnnotationId);
    }),

  toggleLockSelection: () => {
    const targetIds = [
      ...get().selectedAnnotationIds,
    ];
    runMutation((state) => {
      if (targetIds.length === 0) return state;

      const selectedSet = new Set(targetIds);
      const shouldLock = state.annotations.some(
        (annotation) =>
          selectedSet.has(annotation.id) && annotation.data.locked !== true,
      );

      const nextAnnotations = state.annotations.map((annotation) =>
        selectedSet.has(annotation.id)
          ? {
              ...annotation,
              data: {
                ...annotation.data,
                locked: shouldLock,
              },
              updatedAt: Date.now(),
            }
          : annotation,
      );

      return annotationSnapshot(state, nextAnnotations);
    });
  },
  updateStyleForSelection: (stylePatch) => {
    const targetIds = new Set(get().selectedAnnotationIds);
    const generation = getDocumentSessionGeneration();
    return runMutation((state) => {
      if (generation !== getDocumentSessionGeneration()) return null;
      const updates: AnnotationUpdates = [];
      for (const annotation of state.annotations) {
        if (!targetIds.has(annotation.id)) continue;
        const data = prepareAppearanceData(annotation, stylePatch, true);
        if (data) updates.push({ id: annotation.id, data: { data } });
      }
      return patchAnnotations(state, updates);
    }, 'Edit annotation appearance');
  },

  applyAppearancePatches: (updates, historyLabel = 'Match annotation properties') =>
    get().applyAppearanceBatch(updates,historyLabel).then(result=>result.committed),

  applyAppearanceBatch: async (updates, historyLabel = 'Edit selected annotation properties') => {
    const generation = getDocumentSessionGeneration();
    const byId = new Map(updates.map(({ id, patch }) => [id, { ...patch }]));
    const outcomes = new Map<string, AnnotationBatchItemResult>();
    for (const id of byId.keys()) outcomes.set(id,{id,status:'missing'});
    const committed = await runMutation((state) => {
      if (generation !== getDocumentSessionGeneration()) return null;
      const prepared: AnnotationUpdates = [];
      for (const annotation of state.annotations) {
        const patch = byId.get(annotation.id);
        if (!patch) continue;
        const id = annotation.id;
        if (annotation.data.locked) { outcomes.set(id,{id,status:'locked'}); continue; }
        outcomes.set(id,{id,status:'unchanged-or-unsupported'});
        try {
          const data = prepareAppearanceData(annotation, patch);
          if (data) prepared.push({ id, data: { data } });
        } catch (cause) {
          outcomes.set(id,{id,status:'unresolved',reason:String(cause)});
        }
      }
      return patchAnnotations(state, prepared, outcomes);
    }, historyLabel);
    if (!committed || generation !== getDocumentSessionGeneration()) {
      for (const [id,item] of outcomes) if (item.status === 'changed' || generation !== getDocumentSessionGeneration()) {
        outcomes.set(id,{id,status:'unresolved',reason:'Operation was not confirmed in the originating document.'});
      }
    }
    return {committed,items:[...outcomes.values()]};
  },

  transformSelection: async (transform) => {
    const ids=new Set(get().selectedAnnotationIds);
    const generation=getDocumentSessionGeneration();
    const outcomes=new Map<string,AnnotationBatchItemResult>([...ids].map(id=>[id,{id,status:'missing'}]));
    const committed=await runMutation(state=>{
      if(generation!==getDocumentSessionGeneration())return null;
      const members=state.annotations.filter(a=>ids.has(a.id));
      for(const a of members)outcomes.set(a.id,{id:a.id,status:a.data.locked?'locked':'unchanged-or-unsupported'});
      const prepared=planAnnotationGroupTransform(members,transform);
      return patchAnnotations(state,prepared,outcomes);
    },transform.kind==='resize'?'Resize annotation group':'Rotate annotation group');
    if(!committed||generation!==getDocumentSessionGeneration())for(const [id,item] of outcomes){
      if(item.status==='changed'||generation!==getDocumentSessionGeneration())outcomes.set(id,{id,status:'unresolved',reason:'Operation not confirmed in originating document.'});
    }
    return {committed,items:[...outcomes.values()]};
  },

  setPageCalibration: (pageNumber, calibration) => {
    set((state) => ({
      pageCalibrations: { ...state.pageCalibrations, [pageNumber]: calibration },
    }));
  },

  setAllPagesCalibration: (calibration) => {
    set((state) => ({
      pageCalibrations: withPageCalibration(state.pageCalibrations, 'all', calibration),
    }));
  },

  getPageCalibration: (pageNumber) => {
    return get().pageCalibrations[pageNumber] ?? DEFAULT_SCALE_CALIBRATION;
  },
    };
  });

// Calibration is keyed by physical page within the open document session.
let calibrationSession = getDocumentSessionGeneration();
useSessionStore.subscribe(() => {
  const current = getDocumentSessionGeneration();
  if (current === calibrationSession) return;
  calibrationSession = current;
  useAnnotationStore.setState({ pageCalibrations: {} });
});
