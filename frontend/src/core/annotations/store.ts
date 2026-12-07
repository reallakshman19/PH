import {withNativeResourceOperation,hasNativeResourceReferences,setNativeResourceReferenceScope} from '@/core/pdf-annotations/nativeClipboardSource';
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
import { captureDocumentMutationOwner, isDocumentSessionOwnerCurrent, isDocumentMutationOwnerCurrent } from '../session/mutationOwner';
import { useToastStore } from '../toast/store';
import type { PageGraph, PageNode } from '../pages/types';
import { remapAfterRotate } from './pageRemapper';
import { remapAnnotationGeometry, translateCalloutLeaderData, planAnnotationGroupTransform, retainNativeFreeTextDuringGroupResize, planAnnotationGroupLayout, type GroupLayoutOperation, type AnnotationGroupTransform } from './geometryTransform';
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
  captureClipboardPageIntent,
  resolveClipboardPageIntent,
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
const preparedNativeClipboard=new WeakMap<PdfAnnotation,Promise<ExternalClipboardOrigin>>();
const preparedClipboardReferences=new WeakSet<PdfAnnotation>();
function refreshNativeAnnotationScope(){
  const state=useAnnotationStore.getState();
  setNativeResourceReferenceScope('annotations',hasNativeResourceReferences(state.annotations)||hasNativeResourceReferences(state.clipboard)||state.clipboard.some(item=>preparedClipboardReferences.has(item)));
}
async function prepareExternalClipboardOrigin(item:PdfAnnotation):Promise<ExternalClipboardOrigin>{
  const existing=preparedNativeClipboard.get(item);
  if(existing){
    const result=await existing;
    if(!result.persistent&&result.source.assetId){
      const {ensureNativeClipboardSourcePersistent}=await import('@/core/pdf-annotations/nativeClipboardSource');
      result.persistent=await ensureNativeClipboardSourcePersistent(result.source.assetId);
    }
    return result;
  }
  const task=buildExternalClipboardOrigin(item);
  preparedNativeClipboard.set(item,task);
  try{
    const result=await task;
    // The extracted capsule replaces the clipboard's whole-PDF dependency.
    nativeClipboardBytes.delete(item);
    preparedClipboardReferences.add(item);
    refreshNativeAnnotationScope();
    return result;
  }catch(cause){preparedNativeClipboard.delete(item);throw cause;}
}
async function buildExternalClipboardOrigin(item:PdfAnnotation):Promise<ExternalClipboardOrigin>{
  const prior=item.data.nativeCopySource;
  if(prior?.assetId){
    const {ensureNativeClipboardSourcePersistent}=await import('@/core/pdf-annotations/nativeClipboardSource');
    return {source:prior,persistent:await ensureNativeClipboardSourcePersistent(prior.assetId)};
  }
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
  deleteSelection: () => Promise<AnnotationBatchResult>;
  setActiveAnnotationId: (id: string | null) => void;
  setSelection: (ids: string[]) => void;
  toggleSelection: (id: string) => void;
  clearSelection: () => void;
  setAnnotations: (annotations: PdfAnnotation[], pageCalibrations?: AnnotationState['pageCalibrations']) => void;
  applyPageRemap: (annotations: PdfAnnotation[]) => void;
  copySelection: () => void;
  pasteClipboard: (targetPage?: number) => Promise<AnnotationBatchResult>;
  duplicateSelection: () => Promise<AnnotationBatchResult>;
  nudgeSelectedAnnotations: (dx: number, dy: number) => Promise<AnnotationBatchResult>;
  alignSelection: (mode: AlignMode) => Promise<AnnotationBatchResult>;
  distributeSelection: (mode: DistributeMode) => Promise<AnnotationBatchResult>;
  setReviewStatusForSelection: (status: ReviewStatus) => Promise<AnnotationBatchResult>;
  setReviewStatus: (id: string, status: ReviewStatus) => void;
  addReviewReply: (id: string, content: string, author?: string) => void;
  updateReviewReply: (id: string, replyId: string, content: string) => void;
  deleteReviewReply: (id: string, replyId: string) => void;
  toggleLockSelection: () => Promise<AnnotationBatchResult>;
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
      {preserveUnchanged:true},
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

function mutationSelection(state: AnnotationState, annotations: PdfAnnotation[]) {
  const selectedAnnotationIds = normalizeIds(state.selectedAnnotationIds, annotations);
  return {selectedAnnotationIds, activeAnnotationId: state.activeAnnotationId && selectedAnnotationIds.includes(state.activeAnnotationId)
    ? state.activeAnnotationId : selectedAnnotationIds[0] ?? null};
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
    // Native interop may discard unsupported fields. A patch which has
    // no effective model change must not generate an undo entry or success.
    if(Object.entries(guardedPatch).every(([key,value])=>JSON.stringify(value)===JSON.stringify(annotation[key as keyof PdfAnnotation])))return annotation;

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
      selectResult: boolean | ((state: AnnotationState) => boolean) = false,
    ): Promise<boolean> => {
      // Selection is transient. A result can select its new objects only while
      // the user is still at the original selection intent.
      const selectionAtIntent = get();
      const permitResultSelection = typeof selectResult === 'function' ? selectResult
        : (current: AnnotationState) => selectResult
          && current.selectedAnnotationIds === selectionAtIntent.selectedAnnotationIds
          && current.activeAnnotationId === selectionAtIntent.activeAnnotationId;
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
          return permitResultSelection(state) ? next : {...next,...mutationSelection(state,nextAnnotations)};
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

        let applied = false;
        let selectionBeforeApply: Pick<AnnotationState,'selectedAnnotationIds'|'activeAnnotationId'> | undefined;
        let appliedSelection: string[] | undefined;
        let appliedActive:string|null|undefined;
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
            selectionBeforeApply = mutationSelection(current,state.annotations);
            set(permitResultSelection(current) ? next : {...next,...mutationSelection(current,nextAnnotations)});
            appliedSelection = get().selectedAnnotationIds;
            appliedActive=get().activeAnnotationId;
            markAnnotationDirty();
            useThumbnailRevisionStore.getState().bumpAllPageRevisions();
          },
          rollback: () => {
            if (!applied) return;
            const live=get();
            const selection=live.selectedAnnotationIds===appliedSelection && live.activeAnnotationId===appliedActive && selectionBeforeApply
              ? selectionBeforeApply : mutationSelection(live,state.annotations);
            // Rollback only durable fields. Clipboard and later selection
            // interactions are not part of an annotation history transaction.
            set({annotations:state.annotations,nativeDeletionTombstones:state.nativeDeletionTombstones,
              pageCalibrations:state.pageCalibrations,...selection});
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

    // One result lifecycle for queued and immediate operations. A mutation
    // that never entered its derivation is unresolved, not a missing object.
    const runBatch = async (
      ids:readonly string[], label:string,
      derive:(state:AnnotationStore,members:PdfAnnotation[],outcomes:Map<string,AnnotationBatchItemResult>)=>ReturnType<AnnotationMutationDeriver>,
      selectResult = false,
    ):Promise<AnnotationBatchResult>=>{
      const generation=getDocumentSessionGeneration();
      const unique=new Set(ids);
      const outcomes=new Map<string,AnnotationBatchItemResult>([...unique].map(id=>[id,{id,status:'missing'}]));
      let entered=false;
      let committed=false;
      let failure:string|undefined;
      try{
        committed=await runMutation(state=>{
          if(generation!==getDocumentSessionGeneration())return null;
          entered=true;
          const members=state.annotations.filter(a=>unique.has(a.id));
          for(const a of members)outcomes.set(a.id,{id:a.id,status:a.data.locked?'locked':'unchanged-or-unsupported'});
          return derive(state,members,outcomes);
        },label,selectResult);
      }catch(cause){failure=String(cause);}
      const current=generation===getDocumentSessionGeneration();
      if(!committed||!current)for(const [id,item] of outcomes){
        if(!entered||!current||item.status==='changed'||failure)
          outcomes.set(id,{id,status:'unresolved',reason:failure??'Operation not confirmed in the originating document.'});
      }
      const items=[...outcomes.values()];
      const unresolved=items.filter(item=>item.status==='unresolved').length;
      if(current&&unresolved)useToastStore.getState().addToast({type:'info',title:label,
        message:`${items.filter(item=>item.status==='changed').length} changed; ${unresolved} could not be applied and were retained.`,duration:7000});
      return {committed:committed&&current,items};
    };
    const runLayout=(ids:readonly string[],operation:GroupLayoutOperation,label:string)=>
      runBatch(ids,label,(state,members,outcomes)=>patchAnnotations(state,planAnnotationGroupLayout(members,operation),outcomes));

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
    }, 'Edit annotations', true),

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
    }, historyLabel, true),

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
    }, historyLabel, true),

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

  deleteSelection: () => runBatch(get().selectedAnnotationIds,'Delete annotations',(state,members,outcomes)=>{
    const removable:PdfAnnotation[]=[];
    const native:PdfAnnotation[]=[];
    const session=useSessionStore.getState();
    for(const item of members){
      if(item.data.locked)continue;
      if(item.data.nativeSourceRef&&!item.data.nativeCopySource){
        const valid=state.nativeIntegrity.status==='COMPLETE'&&state.nativeIntegrity.documentKey===session.documentKey
          && Boolean(createNativeDeletionTombstone(item,session.documentKey,item.pageId??session.pageGraph?.pages[item.pageNumber-1]?.pageId,'preview'));
        if(!valid){outcomes.set(item.id,{id:item.id,status:'unresolved',reason:'Original native object identity could not be resolved.'});continue;}
        native.push(item);
      }else removable.push(item);
    }
    const tombstones=explicitNativeDeletionCommands(state,native);
    if(tombstones)removable.push(...native);
    else for(const item of native)outcomes.set(item.id,{id:item.id,status:'unresolved',reason:'Native deletion could not be recorded.'});
    if(!removable.length)return null;
    const removed=new Set(removable.map(a=>a.id));
    for(const id of removed)outcomes.set(id,{id,status:'changed'});
    const remainingSelected=state.selectedAnnotationIds.filter(id=>!removed.has(id));
    // Let the snapshot retain the active member unless it was actually removed.
    return {...annotationSnapshot(state,state.annotations.filter(a=>!removed.has(a.id)),remainingSelected),
      nativeDeletionTombstones:tombstones??state.nativeDeletionTombstones};
  }),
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
        activeAnnotationId: state.activeAnnotationId && normalized.includes(state.activeAnnotationId)
          ? state.activeAnnotationId : normalized[0] ?? null,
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
      ), 'Remap annotation pages', true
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
    const owner = captureDocumentMutationOwner();
    const session = owner.session;
    const documentChanged = current.clipboardDocumentKey !== session.documentKey;
    const currentSnapshot = clipboardPageSnapshot(session.pageGraph);
    const destinations=new Map(current.clipboard.map(item=>[item.id,captureClipboardPageIntent(session.pageGraph,targetPage??item.pageNumber)]));
    const ownsDestinationSession=()=>{
      const live=useSessionStore.getState();
      return isDocumentSessionOwnerCurrent(owner) && (live.documentKey===session.documentKey ||
        Boolean(session.originalRevisionId && session.originalRevisionId===live.originalRevisionId));
    };
    const outcomes=new Map<string,AnnotationBatchItemResult>(current.clipboard.map(item=>[item.id,{id:item.id,status:'unresolved',reason:'Source or destination page could not be resolved.'}]));
    const finish=(committed:boolean):AnnotationBatchResult=>{
      const sameSession=ownsDestinationSession();
      if(!committed||!sameSession)for(const [id,item] of outcomes){
        if(!sameSession||item.status==='changed')outcomes.set(id,{id,status:'unresolved',reason:'Paste was not confirmed in the originating destination.'});
      }
      return {committed:committed&&sameSession,items:[...outcomes.values()]};
    };
    const applyPrepared=async(external:Map<string,ExternalClipboardOrigin>):Promise<AnnotationBatchResult>=>{
    if(!ownsDestinationSession())return finish(false);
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
    if (!sourceClipboard.length) return finish(false);
    if([...external.values()].some(item=>!item.persistent))useToastStore.getState().addToast({type:'info',title:'Native clipboard retained in this session',message:'Independent resource storage is unavailable. Save an editable PDF copy before closing.',duration:12000});

    const committed=await runMutation((state) => {
      if (!ownsDestinationSession()) return state;

      const now = Date.now();
      const targetGraph = useSessionStore.getState().pageGraph;
      const sameRevision=isDocumentMutationOwnerCurrent(owner);
      const pasted = sourceClipboard.flatMap(
        (annotation) => {
          try {
          const intent=destinations.get(annotation.id);
          const destination=intent ? resolveClipboardPageIntent(targetGraph,intent)
            : !session.pageGraph && sameRevision ? targetPage??annotation.pageNumber : undefined;
          if(destination===undefined){
            outcomes.set(annotation.id,{id:annotation.id,status:'unresolved',reason:'Destination page was removed or its coordinate basis changed; clipboard retained.'});
            return [];
          }
          // A same-document native object still references the original
          // revision. Only standalone recreation can survive changed bytes.
          if(!documentChanged&&!sameRevision&&!portableAnnotation(annotation)){
            outcomes.set(annotation.id,{id:annotation.id,status:'unresolved',reason:'Native source revision changed; copy the source again.'});
            return [];
          }
          const recreate=documentChanged||!sameRevision;
          const offsetX = 18;
          const offsetY = 18;
          const clonedData = cloneAnnotationData(annotation, now, { x: offsetX, y: offsetY });
          const origin=external.get(annotation.id);
          const data = recreate&&!origin ? detachPortableNativeData(clonedData) : clonedData;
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
          const sourceRotation = recreate
            ? sourceClipboardRotation(current.clipboardPageSnapshot,annotation.pageNumber)
            : session.pageGraph?.pages[annotation.pageNumber - 1]?.rotation;
          // Construct the original intended placement first, then transform
          // it into the destination's live display basis. Native resource
          // coordinates remain in their original donor PDF basis.
          const targetRotation = intent?.rotation ?? targetGraph?.pages[destination - 1]?.rotation;
          if(recreate&&!origin&&sourceRotation!==undefined&&targetRotation!==undefined){
            recreatePortableOrientation(annotation,data,sourceRotation,targetRotation);
          }
          if (!recreate && annotation.data.nativeMarkupRotationSourceHash && sourceRotation !== undefined && targetRotation !== undefined) {
            const offset = (annotation.data.nativeMarkupPreviewOffset ?? 0) + (sourceRotation - targetRotation) / 90;
            if (Number.isInteger(offset)) data.nativeMarkupPreviewOffset = ((offset % 4) + 4) % 4;
          }
          const draft = annotation.data.nativeMarkupDraft;
          if (!recreate && draft && destination !== annotation.pageNumber) {
            const validRotations = sourceRotation !== undefined && targetRotation !== undefined
              && [0, 90, 180, 270].includes(sourceRotation) && [0, 90, 180, 270].includes(targetRotation);
            data.nativeMarkupDraft = { ...draft, basisRotation: validRotations
              ? ((draft.basisRotation + targetRotation! - sourceRotation!) % 360 + 360) % 360 : -1 };
          }
          const basis = annotation.data.nativeStampBasisRotation;
          if (!recreate && annotation.type === 'stamp' && annotation.data.nativeStampAppearanceKind !== 'imported'
            && typeof basis === 'number' && sourceRotation !== undefined && targetRotation !== undefined) {
            data.nativeStampCopySourceBasisRotation = annotation.data.nativeStampCopySourceBasisRotation ?? basis;
            data.nativeStampBasisRotation = ((basis + targetRotation - sourceRotation) % 360 + 360) % 360;
          }
          const copy=annotationForTargetPage(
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
          );
          const liveRotation=targetGraph?.pages[destination-1]?.rotation;
          const angle=intent&&liveRotation!==undefined?((liveRotation-intent.rotation)%360+360)%360:0;
          const placed=angle&&intent?remapAfterRotate([copy],[{
            pageIndex:destination-1,angle,
            width:intent.rotation%180===0?intent.width:intent.height,
            height:intent.rotation%180===0?intent.height:intent.width,
          }])[0]:copy;
          outcomes.set(annotation.id,{id:annotation.id,status:'changed'});
          return [placed];
          } catch (cause) {
            outcomes.set(annotation.id,{id:annotation.id,status:'unresolved',reason:String(cause)});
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
    }, 'Paste annotation group', state =>
      state.selectedAnnotationIds === current.selectedAnnotationIds
      && state.activeAnnotationId === current.activeAnnotationId);
    const result=finish(committed);
    const unresolved=result.items.filter(item=>item.status==='unresolved').length;
    if(unresolved && ownsDestinationSession() && skipped===0)useToastStore.getState().addToast({
      type:'info',title:'Clipboard items retained',message:`${unresolved} item(s) could not be placed in their intended page or coordinate basis. Clipboard retained.`,duration:7000});
    return result;
    };
    const candidates=documentChanged?current.clipboard.filter(item=>!portableAnnotation(item)&&!item.data.nativeIdentityAmbiguous
      && (item.data.nativeCopySource?.assetId||nativeClipboardBytes.has(item)||preparedNativeClipboard.has(item))):[];
    if(!candidates.length)return applyPrepared(new Map()).catch(cause=>{
      logError('annotation','Clipboard paste failed',{error:String(cause)});return finish(false);
    });
    // A failed resource extraction never discards the remaining clipboard.
    // Process sequentially to avoid parsing multiple large source PDFs at once.
    return withNativeResourceOperation(async()=>{
      const origins=new Map<string,ExternalClipboardOrigin>();
      for(const item of candidates){
        if(!ownsDestinationSession())return finish(false);
        try{origins.set(item.id,await prepareExternalClipboardOrigin(item));}
        catch(cause){
          outcomes.set(item.id,{id:item.id,status:'unresolved',reason:String(cause)});
          logError('annotation','Native clipboard resource retained without paste',{id:item.id,error:String(cause)});
        }
      }
      return applyPrepared(origins);
    }).catch(cause=>{
      logError('annotation','Native clipboard preparation failed',{error:String(cause)});return finish(false);
    });
  },

  duplicateSelection: () => {
    const invocationState=get();
    const ids=invocationState.selectedAnnotationIds.length?invocationState.selectedAnnotationIds:invocationState.activeAnnotationId?[invocationState.activeAnnotationId]:[];
    return runBatch(ids,'Duplicate annotation group',(state,members,outcomes)=>{
      const now=Date.now();
      const duplicated:PdfAnnotation[]=[];
      for(const annotation of members){
        try{
          const copy:PdfAnnotation={...annotation,id:uuidv4(),
            rect:{...annotation.rect,x:annotation.rect.x+20,y:annotation.rect.y+20},
            data:cloneAnnotationData(annotation,now,{x:20,y:20}),createdAt:now,updatedAt:now};
          duplicated.push(copy);
          // Copying a locked source does not modify that source. Preserve its
          // existing lock semantics on the new copy, as the legacy command did.
          outcomes.set(annotation.id,{id:annotation.id,status:'changed'});
        }catch(cause){outcomes.set(annotation.id,{id:annotation.id,status:'unresolved',reason:String(cause)});}
      }
      if(!duplicated.length)return null;
      return annotationSnapshot(state,[...state.annotations,...duplicated],duplicated.map(a=>a.id),duplicated[0]?.id??null);
    },true);
  },
  nudgeSelectedAnnotations: (dx,dy) => {
    const state=get();
    const ids=state.selectedAnnotationIds.length?state.selectedAnnotationIds:state.activeAnnotationId?[state.activeAnnotationId]:[];
    return runLayout(ids,{kind:'nudge',dx,dy},'Nudge annotations');
  },
  alignSelection: mode=>runLayout(get().selectedAnnotationIds,{kind:'align',mode},'Align annotations'),
  distributeSelection: mode=>runLayout(get().selectedAnnotationIds,{kind:'distribute',mode},'Distribute annotations'),
  setReviewStatusForSelection:status=>runBatch(get().selectedAnnotationIds,'Update review status',(state,members,outcomes)=>{
    const changes=new Map<string,PdfAnnotation>();
    const now=Date.now();
    // Review status is conversation metadata, not geometry. Retain the
    // established ability to review locked objects without unlocking them.
    for(const item of members){
      try{
        if(item.data.review?.status===status){outcomes.set(item.id,{id:item.id,status:'unchanged-or-unsupported'});continue;}
        changes.set(item.id,withAnnotationReviewStatus(item,status,now));
        outcomes.set(item.id,{id:item.id,status:'changed'});
      }catch(cause){outcomes.set(item.id,{id:item.id,status:'unresolved',reason:String(cause)});}
    }
    return changes.size?annotationSnapshot(state,state.annotations.map(item=>changes.get(item.id)??item)):null;
  }),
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

  toggleLockSelection:()=>runBatch(get().selectedAnnotationIds,'Change annotation locks',(state,members,outcomes)=>{
    const shouldLock=members.some(item=>item.data.locked!==true);
    const changes=new Map<string,PdfAnnotation>();
    const now=Date.now();
    for(const item of members){
      if(Boolean(item.data.locked)===shouldLock){outcomes.set(item.id,{id:item.id,status:'unchanged-or-unsupported'});continue;}
      changes.set(item.id,{...item,data:{...item.data,locked:shouldLock},updatedAt:now});
      outcomes.set(item.id,{id:item.id,status:'changed'});
    }
    return changes.size?annotationSnapshot(state,state.annotations.map(item=>changes.get(item.id)??item)):null;
  }),
  updateStyleForSelection:stylePatch=>runBatch(get().selectedAnnotationIds,'Edit annotation appearance',(state,members,outcomes)=>{
    const updates:AnnotationUpdates=[];
    for(const annotation of members){
      try{
        const data=prepareAppearanceData(annotation,stylePatch,true);
        if(data)updates.push({id:annotation.id,data:{data}});
      }catch(cause){outcomes.set(annotation.id,{id:annotation.id,status:'unresolved',reason:String(cause)});}
    }
    return patchAnnotations(state,updates,outcomes);
  }).then(result=>result.committed),

  applyAppearancePatches: (updates, historyLabel = 'Match annotation properties') =>
    get().applyAppearanceBatch(updates,historyLabel).then(result=>result.committed),

  applyAppearanceBatch: (updates,historyLabel='Edit selected annotation properties')=>{
    const byId=new Map(updates.map(({id,patch})=>[id,{...patch}]));
    return runBatch([...byId.keys()],historyLabel,(state,members,outcomes)=>{
      const prepared:AnnotationUpdates=[];
      for(const annotation of members){
        if(annotation.data.locked)continue;
        try{
          const data=prepareAppearanceData(annotation,byId.get(annotation.id)!);
          if(data)prepared.push({id:annotation.id,data:{data}});
        }catch(cause){outcomes.set(annotation.id,{id:annotation.id,status:'unresolved',reason:String(cause)});}
      }
      return patchAnnotations(state,prepared,outcomes);
    });
  },
  transformSelection: transform=>runBatch(get().selectedAnnotationIds,transform.kind==='resize'?'Resize annotation group':'Rotate annotation group',
    (state,members,outcomes)=>{
      if(transform.kind==='resize'&&(transform.scaleX!==1||transform.scaleY!==1)){
        for(const item of members)if(retainNativeFreeTextDuringGroupResize(item)){
          outcomes.set(item.id,{id:item.id,status:'unchanged-or-unsupported',reason:'Original native appearance was kept unchanged.'});
        }
      }
      return patchAnnotations(state,planAnnotationGroupTransform(members,transform),outcomes);
    }),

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

/** Track live model and clipboard references, including prepared capsules. */
useAnnotationStore.subscribe((next,previous)=>{
  if(next.annotations!==previous.annotations||next.clipboard!==previous.clipboard)refreshNativeAnnotationScope();
});
