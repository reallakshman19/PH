import { v4 as uuidv4 } from 'uuid';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { BorrowedBytesSource } from '@/adapters/document-source/BorrowedBytesSource';
import { saveAnnotations } from '@/core/annotations/persistence';
import { transferAppBookmarks } from '@/core/bookmarks/persistence';
import { useAnnotationStore } from '@/core/annotations/store';
import { normalizeAnnotationPageAnchors } from '@/core/annotations/pageAnchor';
import type { PdfAnnotation } from '@/core/annotations/types';
import {peekEngineeringSessions} from '@/core/engineering-v3/projectSessions';
import type {EngineeringProjectArchive} from '@/core/engineering-v3/projectArchive';
import {captureEngineeringData,useEngineeringStore,bindEngineeringRevision} from '@/core/engineering-workspace/store';
import { useHistoryStore } from '@/core/document-history/store';
import { publishHistoryJournalManifest, HistoryPublicationConflict, retainVolatileHistoryManifest, persistVolatileHistoryManifest } from '@/core/document-history/journal/registry';
import { useToastStore } from '@/core/toast/store';
import { warn } from '@/core/logger/service';
import {
  attachHistoryJournalBarrierState,
  prepareHistoryJournalMutation,
} from '@/core/document-history/journal/appendMutation';
import type {
  HistoryRevisionLocator,
  HistoryState,
  Transaction,
} from '@/core/document-history/types';
import { clonePageGraph, rekeyPageGraph } from '@/core/pages/pageGraph';
import type { PageGraph, PageNode } from '@/core/pages/types';
import { useSessionStore } from '@/core/session/store';
import {
  assertDocumentMutationOwner, captureDocumentMutationOwner, isDocumentSessionOwnerCurrent,
  StaleDocumentMutationError, type DocumentMutationOwner,
} from '@/core/session/mutationOwner';
import { ensureStoredRevision } from '@/core/revision-store/ensureRevision';
import {
  acquireRevisionStoreExclusiveLease,
} from '@/core/revision-store/exclusion';
import { resolveWorkingRevisionStore } from '@/core/revision-store/registry';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import type {WriterAssetRecordV2} from '@/core/writer-v2/persistence/indexedDbWriterStore';
import {persistWriterAssetReferences} from '@/core/writer-v2/persistence/writerAssetDurability';
import { normalizeWriterPageAnchors, reanchorWriterElementsAfterPageGraphChange } from '@/core/writer-v2/writerPageAnchor';
import { ownsPdfOverlayRevision, publishPdfFlowRevision, rekeyPdfFlowWriterRevision } from '@/core/writer-v2/persistence/writerFlowRevision';
import {
  cloneOcrPageAnchoredState,
  normalizeOcrPageAnchoredState,
  reanchorOcrPageStateAfterPageGraphChange,
  rekeyOcrPageAnchoredState,
  type OcrPageAnchoredState,
  remapOcrCropState,
} from '@/core/ocr/ocrPageAnchor';
import { recomputeOcrDerivedState, useOcrStore } from '@/core/ocr/ocrStore';
import type {
  CommandExecutionMode,
  PdfCommand,
} from '../types';

export type DocumentMutationStage = 'prepare' | 'persistence' | 'commit';

export class DocumentMutationTransactionError extends Error {
  readonly stage: DocumentMutationStage;
  readonly cause?: unknown;

  constructor(stage: DocumentMutationStage, message: string, cause?: unknown) {
    super(message);
    this.name = 'DocumentMutationTransactionError';
    this.stage = stage;
    this.cause = cause;
  }
}

export interface OcrPageMutationPolicy {
  invalidatePageIds?: readonly string[];
  rebindByPageIndex?: boolean;
  clearIfPageCountChanged?: boolean;
}

export interface DocumentMutationRevisionMetadata {
  beforePageCount: number;
  afterPageCount: number;
}

export interface CommitDocumentMutationInput {
  /** Recheck the captured output source at the synchronous publication boundary. */
  assertPreparedOutputSource?:()=>void;
  owner?: DocumentMutationOwner;
  command: PdfCommand;
  label: string;
  beforeBytes: Uint8Array;
  afterBytes: Uint8Array;
  nextAnnotations?: PdfAnnotation[];
  /** Native edits/deletions already serialized into the committed PDF. */
  nativeChangesMaterialized?: {
    annotations: readonly PdfAnnotation[];
    tombstones: readonly import('@/core/annotations/nativeIntegrity').NativeDeletionTombstone[];
  };
  nextWriterElements?: WriterElementV2[];
  nextWriterAssets?:readonly WriterAssetRecordV2[];
  nextSelectedPages?: number[];
  nextCurrentPage?: number;
  nextPageGraph?: PageGraph<PageNode> | null;
  nextOcrState?: OcrPageAnchoredState | null;
  ocrPagePolicy?: OcrPageMutationPolicy;
  ocrCropChanges?: ReadonlyMap<number, import('@/core/pdf-mutation/pdfMarginCropping').PageCropChange>;
  revisionMetadata?: DocumentMutationRevisionMetadata;
  executionMode?: CommandExecutionMode;
  recoveryRevision?: {
    revisionId: string;
    bytes: Uint8Array;
  };
  signal?: AbortSignal;
}

export interface CommittedDocumentMutation {
  nextBytes: Uint8Array;
  nextPageCount: number;
  nextDocumentKey: string;
  activeRevisionId: string | null;
}

function validatedRevisionPageCounts(
  metadata: DocumentMutationRevisionMetadata,
  sessionPageCount: number,
  sessionHasDocument: boolean,
  sessionPageGraph: PageGraph<PageNode> | null,
): readonly [number, number] {
  const { beforePageCount, afterPageCount } = metadata;

  for (const [name, value] of [
    ['beforePageCount', beforePageCount],
    ['afterPageCount', afterPageCount],
  ] as const) {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(
        `Revision metadata ${name} must be a positive integer; received ${value}.`,
      );
    }
  }

  if (
    sessionHasDocument
    && sessionPageCount !== beforePageCount
  ) {
    throw new Error(
      `Revision metadata beforePageCount ${beforePageCount} does not match active session page count ${sessionPageCount}.`,
    );
  }

  if (
    sessionPageGraph
    && sessionPageGraph.pages.length !== beforePageCount
  ) {
    throw new Error(
      `Revision metadata beforePageCount ${beforePageCount} does not match active PageGraph count ${sessionPageGraph.pages.length}.`,
    );
  }

  return [beforePageCount, afterPageCount] as const;
}

function toTransactionError(
  stage: DocumentMutationStage,
  message: string,
  error: unknown,
): DocumentMutationTransactionError {
  if (error instanceof StaleDocumentMutationError) throw error;
  if (error instanceof DocumentMutationTransactionError) return error;
  const reason = error instanceof Error ? error.message : String(error);
  return new DocumentMutationTransactionError(stage, `${message}: ${reason}`, error);
}

async function publishMutationRevision(
  session: ReturnType<typeof useSessionStore.getState>,
  documentKey: string,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!session.revisionStoreId) {
    return null;
  }

  const store = resolveWorkingRevisionStore(
    session.revisionStoreId,
  );
  if (!store) {
    throw new Error(
      `WorkingRevisionStore ${session.revisionStoreId} is not registered.`,
    );
  }

  const revision = await ensureStoredRevision({
    store,
    revisionId: documentKey,
    source: new BorrowedBytesSource({
      id: `mutation:${documentKey}`,
      bytes,
    }),
    signal,
  });
  return revision.revisionId;
}

function revisionHistoryBacking(
  storeId: string | null | undefined,
  revisionId: string | null | undefined,
): Pick<HistoryState, 'revision' | 'activeRevisionId'> | null {
  if (!storeId || !revisionId) return null;

  const revision: HistoryRevisionLocator = {
    storeId,
    revisionId,
  };
  return {
    revision,
    activeRevisionId: revisionId,
  };
}

function writerHistorySnapshot() {
  const writer = useWriterV2Store.getState();
  return {
    ...(writer.documentMeta?.mode ? { documentMode: writer.documentMeta.mode } : {}),
    elements: writer.elements.map((element) => ({
      ...element,
      rect: { ...element.rect },
      style: { ...element.style },
    })),
    selectedIds: [...writer.selectedIds],
    activeId: writer.activeId,
  };
}

function restoreWriterSnapshot(snapshot: ReturnType<typeof useWriterV2Store.getState>): void {
  useWriterV2Store.setState(snapshot);
}

function currentOcrPageState(): OcrPageAnchoredState {
  const ocr = useOcrStore.getState();
  return {
    documentFingerprint: ocr.documentFingerprint,
    result: ocr.result,
    corrections: ocr.corrections,
    regions: ocr.regions,
    selectedPageIndexes: ocr.selectedPageIndexes,
    reviewFocus: ocr.reviewFocus,
  };
}

function commitOcrPageState(state: OcrPageAnchoredState): void {
  const current = useOcrStore.getState();
  const hasOcrState = Boolean(
    state.documentFingerprint
    || state.result
    || state.corrections.length > 0
    || state.regions.length > 0
    || state.selectedPageIndexes.length > 0
    || state.reviewFocus,
  );

  useOcrStore.setState(
    recomputeOcrDerivedState({
      ...current,
      ...cloneOcrPageAnchoredState(state),
      activeJobId: null,
      jobs: [],
      dirty: hasOcrState,
      lastUpdatedAt: hasOcrState
        ? new Date().toISOString()
        : current.lastUpdatedAt,
    }),
  );
}

/**
 * Persists dependent annotation state before any in-memory commit. Session,
 * annotation, Writer, OCR and history stores are then mutated as one synchronous transaction;
 * if any commit step throws, all stores are restored to their snapshots.
 */
export async function commitDocumentMutation(
  input: CommitDocumentMutationInput,
): Promise<CommittedDocumentMutation> {
  let beforePageCount: number;
  let afterPageCount: number;
  let nextDocumentKey: string;

  const owner = input.owner ?? captureDocumentMutationOwner();
  assertDocumentMutationOwner(owner);
  const sessionSnapshot = owner.session;
  const isRecoveryReplay =
    input.executionMode === 'recovery-replay';
  const recoveryRevision =
    input.recoveryRevision;

  try {
    if (isRecoveryReplay && !recoveryRevision) {
      throw new Error(
        'Recovery replay requires authoritative immutable revision bytes.',
      );
    }
    if (!isRecoveryReplay && recoveryRevision) {
      throw new Error(
        'Authoritative recovery revision bytes are valid only in recovery-replay mode.',
      );
    }

    const effectiveAfterBytes =
      recoveryRevision?.bytes
      ?? input.afterBytes;
    const pageCountsPromise = input.revisionMetadata
      ? Promise.resolve(
          validatedRevisionPageCounts(
            input.revisionMetadata,
            sessionSnapshot.pageCount,
            sessionSnapshot.workingBytes !== null,
            sessionSnapshot.pageGraph,
          ),
        )
      : Promise.all([
          PdfEditAdapter.countPages(input.beforeBytes),
          PdfEditAdapter.countPages(effectiveAfterBytes),
        ]);

    const [pageCounts, documentKey] = await Promise.all([
      pageCountsPromise,
      FileAdapter.hashBytes(effectiveAfterBytes),
    ]);

    assertDocumentMutationOwner(owner);
    [beforePageCount, afterPageCount] = pageCounts;
    if (
      recoveryRevision
      && documentKey !== recoveryRevision.revisionId
    ) {
      throw new Error(
        `Recovery revision bytes hash to ${documentKey}, expected ${recoveryRevision.revisionId}.`,
      );
    }
    nextDocumentKey = documentKey;
  } catch (error) {
    throw toTransactionError(
      'prepare',
      'Unable to prepare document mutation',
      error,
    );
  }
  const effectiveAfterBytes =
    recoveryRevision?.bytes
    ?? input.afterBytes;
  const pageGraphForCommit =
    input.nextPageGraph === undefined
      ? sessionSnapshot.pageGraph
      : input.nextPageGraph;

  if (
    pageGraphForCommit
    && pageGraphForCommit.pages.length !== afterPageCount
  ) {
    throw new DocumentMutationTransactionError(
      'prepare',
      `PageGraph count ${pageGraphForCommit.pages.length} does not match mutated PDF page count ${afterPageCount}`,
    );
  }

  const assertMaterializedAnnotationSnapshot = () => {
    if (!input.nativeChangesMaterialized) return;
    const current = useAnnotationStore.getState();
    if (current.annotations !== input.nativeChangesMaterialized.annotations
      || current.nativeDeletionTombstones !== input.nativeChangesMaterialized.tombstones) {
      throw new DocumentMutationTransactionError('prepare', 'Native annotation changes arrived during page reorder; the active edits were retained.');
    }
  };
  assertMaterializedAnnotationSnapshot();
  const annotationState = useAnnotationStore.getState();
  const remappedTombstones = input.nativeChangesMaterialized ? [] : (
    nextDocumentKey === sessionSnapshot.documentKey
      ? annotationState.nativeDeletionTombstones
      : annotationState.nativeDeletionTombstones
          .map((tombstone) => {
            if (!pageGraphForCommit) {
              return {
                ...tombstone,
                sourceRevision: nextDocumentKey,
              };
            }
            const newIndex = pageGraphForCommit.pages.findIndex(
              (page) => page.pageId === tombstone.pageId,
            );
            if (newIndex === -1) {
              return null;
            }
            return {
              ...tombstone,
              sourceRevision: nextDocumentKey,
              pageNumber: newIndex + 1,
              pageId: pageGraphForCommit.pages[newIndex]!.pageId,
            };
          })
          .filter((t): t is typeof annotationState.nativeDeletionTombstones[number] => t !== null)
  );
  const annotationsToPersist = normalizeAnnotationPageAnchors(
    input.nextAnnotations ?? annotationState.annotations,
    pageGraphForCommit,
  );
  const ocrBefore = normalizeOcrPageAnchoredState(
    currentOcrPageState(),
    sessionSnapshot.pageGraph,
  );
  const shouldClearOpaqueOcr = Boolean(
    input.ocrPagePolicy?.clearIfPageCountChanged
    && beforePageCount !== afterPageCount,
  );
  const emptyOcrState: OcrPageAnchoredState = {
    documentFingerprint: ocrBefore.documentFingerprint,
    result: null,
    corrections: [],
    regions: [],
    selectedPageIndexes: [],
    reviewFocus: null,
  };
  const ocrForTargetGraph =
    input.nextOcrState === null || shouldClearOpaqueOcr
      ? emptyOcrState
      : input.nextOcrState
        ? normalizeOcrPageAnchoredState(input.nextOcrState, pageGraphForCommit)
        : input.ocrPagePolicy?.rebindByPageIndex
          ? normalizeOcrPageAnchoredState(ocrBefore, pageGraphForCommit)
          : sessionSnapshot.pageGraph && pageGraphForCommit
            ? reanchorOcrPageStateAfterPageGraphChange(
                ocrBefore,
                sessionSnapshot.pageGraph,
                pageGraphForCommit,
                {
                  dropPageIds: input.ocrPagePolicy?.invalidatePageIds,
                },
              )
            : normalizeOcrPageAnchoredState(ocrBefore, pageGraphForCommit);
  const ocrForCommit = rekeyOcrPageAnchoredState(
    input.ocrCropChanges ? remapOcrCropState(ocrForTargetGraph, input.ocrCropChanges) : ocrForTargetGraph,
    nextDocumentKey,
  );

  const engineeringSource=captureEngineeringData(sessionSnapshot.workingBytes);
  const engineeringAtStart=useEngineeringStore.getState();
  let engineeringNext:typeof engineeringSource;
  let v3Source:EngineeringProjectArchive|undefined,v3Next:EngineeringProjectArchive|undefined;
  let preparedV3:import('@/core/engineering-v3/sharedProject').PreparedEngineeringRevision|undefined;
  const sourceKey=sessionSnapshot.documentKey;
  const sourceRevision=sessionSnapshot.activeRevisionId??sourceKey;
  const engineeringWarnings:string[]=[];
  const v3=sourceKey&&sourceRevision&&(peekEngineeringSessions(sourceKey)?.size||typeof indexedDB!=='undefined')?await import('@/core/engineering-v3/sharedProject'):undefined;
  if(v3&&sourceKey&&sourceRevision){
    const captured=await v3.captureEngineeringRevisionForMutation(sourceKey,sourceRevision);
    v3Source=captured.archive;
    engineeringWarnings.push(...captured.warnings);
  }
  if((engineeringSource||v3Source)&&sessionSnapshot.pageGraph&&pageGraphForCommit&&!input.ocrCropChanges&&!input.ocrPagePolicy?.clearIfPageCountChanged&&!input.ocrPagePolicy?.rebindByPageIndex){
    const [{engineeringPageTransfer},{WorkflowDependencyExecution}]=await Promise.all([import('@/core/engineering-workspace/revisionGeometry'),import('@/core/macro/workers/dependencyExecution')]);
    const transfer=engineeringPageTransfer(sessionSnapshot.pageGraph,pageGraphForCommit,input.ocrPagePolicy?.invalidatePageIds);
    const worker=new WorkflowDependencyExecution();
    try{
      const project={fingerprint:sessionSnapshot.documentKey??nextDocumentKey,engineering:engineeringSource,engineeringV3:v3Source};
      const rotated=transfer.rotations.length?await worker.rotate(project,transfer.rotations,input.signal):project;
      const result=await worker.remap(rotated,transfer.mapping,input.signal,transfer.mapping.length===sessionSnapshot.pageGraph.pages.length&&transfer.mapping.every(([a,b])=>a===b));
      engineeringNext=result?.engineering;v3Next=result?.engineeringV3;
      engineeringWarnings.push(...(result?.warnings??[]),...worker.takeWarnings());
    }catch(error){engineeringWarnings.push('Engineering transfer unavailable; source engineering retained in history: '+String(error));}
    finally{worker.dispose();}
  }
  const revisionLease =
    sessionSnapshot.revisionStoreId
      ? await acquireRevisionStoreExclusiveLease({
          storeId:
            sessionSnapshot.revisionStoreId,
        })
      : null;

  try {
    assertDocumentMutationOwner(owner);
    let publishedRevisionId: string | null;
    try {
      publishedRevisionId = await publishMutationRevision(
      sessionSnapshot,
      nextDocumentKey,
      effectiveAfterBytes,
      input.signal,
    );
    } catch (error) {
      throw toTransactionError(
        'persistence',
        'Document mutation was not committed because working revision publication failed',
        error,
      );
    }

  assertDocumentMutationOwner(owner);
  if(v3&&v3Source&&v3Next&&sourceRevision){
    if(!v3.sameEngineeringRevision(v3Source,sourceRevision))engineeringWarnings.push('Canvas source changed during transfer; captured geometry transferred, newer edits retained at source.');
    // Target bytes already have their immutable revision ID, but the history
    // cursor is not yet published. Stage only V3 data, never block PDF work
    // on an engineering storage failure.
    try{preparedV3=await v3.prepareDurableEngineeringRevision(v3Next,nextDocumentKey,publishedRevisionId??nextDocumentKey);}
    catch(error){engineeringWarnings.push('Canvas V3 revision staging unavailable: '+String(error));}
  }
  assertDocumentMutationOwner(owner);
  if (input.executionMode !== 'recovery-replay') {
    try {
      await saveAnnotations(
        nextDocumentKey,
        annotationsToPersist,
        {
          nativeDeletionTombstones: remappedTombstones,
        },
      );
    } catch (error) {
      throw toTransactionError(
        'persistence',
        'Document mutation was not committed because annotation persistence failed',
        error,
      );
    }
  }

  assertDocumentMutationOwner(owner);
  assertMaterializedAnnotationSnapshot();
  if (sessionSnapshot.documentKey && sessionSnapshot.documentKey !== nextDocumentKey) {
    try {
      await transferAppBookmarks(sessionSnapshot.documentKey, nextDocumentKey,
        sessionSnapshot.pageGraph, pageGraphForCommit, beforePageCount, afterPageCount);
    } catch (error) {
      warn('history', 'Custom bookmarks retained under the previous revision', { reason: String(error) });
      useToastStore.getState().addToast({ type: 'info', title: 'Bookmark transfer warning',
        message: 'Custom bookmarks remain available in the previous revision. The PDF edit can continue.' });
    }
    assertDocumentMutationOwner(owner);
    assertMaterializedAnnotationSnapshot();
  }
  const annotationSnapshot = useAnnotationStore.getState();
  let writerSnapshot = useWriterV2Store.getState();
  // Ordinary native content edits need no explicit Writer geometry transform,
  // but the live overlay still belongs to the next PDF revision.
  const implicitWriterTransfer = input.nextWriterElements === undefined;
  const writerElementsFor = (current: typeof writerSnapshot) => {
    const elements = input.nextWriterElements ?? (ownsPdfOverlayRevision(current, sessionSnapshot.documentKey)
      ? current.elements : undefined);
    if (elements === undefined) return undefined;
    if (implicitWriterTransfer && sessionSnapshot.pageGraph && pageGraphForCommit && sessionSnapshot.pageGraph !== pageGraphForCommit) {
      return reanchorWriterElementsAfterPageGraphChange(elements, sessionSnapshot.pageGraph, pageGraphForCommit);
    }
    return normalizeWriterPageAnchors(elements, pageGraphForCommit);
  };
  let writerElementsToCommit = writerElementsFor(writerSnapshot);
  const ocrStoreSnapshot = useOcrStore.getState();
  let writerBefore = writerHistorySnapshot();
  // Preserve immutable asset identities used by either history direction. The
  // existing asset store is revision-scoped, so retain both ownership keys.
  const stagedWriterAssets=input.nextWriterAssets??[];
  let mergedWriterAssets:WriterAssetRecordV2[]|undefined;
  if(stagedWriterAssets.length&&(!writerElementsToCommit||writerSnapshot.documentMeta?.mode!=='pdfOverlay'||writerSnapshot.currentDocumentFingerprint!==sessionSnapshot.documentKey||writerSnapshot.documentMeta.documentFingerprint!==sessionSnapshot.documentKey||writerSnapshot.elements.some(element=>element.documentFingerprint!==sessionSnapshot.documentKey)||writerSnapshot.assetRecords.some(asset=>asset.documentFingerprint!==sessionSnapshot.documentKey)))throw new DocumentMutationTransactionError('prepare','Live Writer ownership changed; the editable workflow result is available as a separate copy.');
  if(writerElementsToCommit&&writerSnapshot.documentMeta?.mode==='pdfOverlay'&&(stagedWriterAssets.length||writerSnapshot.assetRecords.length)){
    const assetsById=new Map(writerSnapshot.assetRecords.map(asset=>[asset.id,asset]));
    for(const asset of stagedWriterAssets){
      if(asset.documentFingerprint!==sessionSnapshot.documentKey||assetsById.has(asset.id))throw new DocumentMutationTransactionError('prepare','Macro Writer asset ownership is ambiguous; preserve the separate editable result.');
      assetsById.set(asset.id,asset);
    }
    const required=new Set([...writerSnapshot.elements,...writerElementsToCommit].flatMap(element=>[...(element.assetIds??[]),...(element.imageAssetId?[element.imageAssetId]:[])]));
    mergedWriterAssets=[...assetsById.values()];
    try{
      if(sessionSnapshot.documentKey)await persistWriterAssetReferences(sessionSnapshot.documentKey,[...required].filter(id=>writerSnapshot.assetRecords.some(asset=>asset.id===id)),writerSnapshot.assetRecords.map(asset=>({...asset,documentFingerprint:sessionSnapshot.documentKey!})));
      await persistWriterAssetReferences(nextDocumentKey,[...required],mergedWriterAssets.map(asset=>({...asset,documentFingerprint:nextDocumentKey})));
    }catch(error){
      warn('history','Writer assets retained in live memory; durable asset persistence incomplete',{reason:String(error)});
      useToastStore.getState().addToast({type:'info',title:'Writer asset storage warning',message:'The editable images remain available in this session. Save an editable PDF before closing. '+String(error),duration:15000});
    }
    assertDocumentMutationOwner(owner);
    if(!implicitWriterTransfer&&(useWriterV2Store.getState().elements!==writerSnapshot.elements||useWriterV2Store.getState().assetRecords!==writerSnapshot.assetRecords))throw new DocumentMutationTransactionError('prepare','Writer changed during asset preparation; retain the computed output separately.');
  }
  const engineeringSnapshot=useEngineeringStore.getState();
  const historyState = useHistoryStore.getState();
  const historySnapshot = historyState;
  type StructuralSnapshot={session:typeof sessionSnapshot;annotations:typeof annotationSnapshot;writer:typeof writerSnapshot;ocr:typeof ocrStoreSnapshot;engineering:typeof engineeringSnapshot;history:typeof historySnapshot};
  const beforeSnapshot:StructuralSnapshot={session:sessionSnapshot,annotations:annotationSnapshot,writer:writerSnapshot,ocr:ocrStoreSnapshot,engineering:engineeringSnapshot,history:historySnapshot};
  const captureSnapshot=():StructuralSnapshot=>({session:useSessionStore.getState(),annotations:useAnnotationStore.getState(),writer:useWriterV2Store.getState(),ocr:useOcrStore.getState(),engineering:useEngineeringStore.getState(),history:useHistoryStore.getState()});
  let afterSnapshot:StructuralSnapshot|undefined;

  const transactionId = uuidv4();
  const transactionTimestamp = Date.now();
  const recordHistory =
    input.executionMode !== 'recovery-replay';

  let preparedJournal:
    Awaited<ReturnType<typeof prepareHistoryJournalMutation>>;
  try {
    preparedJournal = recordHistory
      ? await prepareHistoryJournalMutation({
      journalStoreId:
        sessionSnapshot.historyJournalStoreId,
      journalId: sessionSnapshot.historyJournalId,
      revisionStoreId:
        sessionSnapshot.revisionStoreId,
      beforeRevisionId:
        sessionSnapshot.activeRevisionId,
      afterRevisionId: publishedRevisionId,
      transactionId,
      currentTransactionId:historyState.undoStack.at(-1)?.id??historyState.baseTransactionId??null,
      command: input.command,
          createdAt: new Date(
            transactionTimestamp,
          ).toISOString(),
        })
      : null;
  } catch (error) {
    throw toTransactionError(
      'persistence',
      'Document mutation was not committed because history journal preparation failed',
      error,
    );
  }

  assertDocumentMutationOwner(owner);
  const previousAfter = historyState.undoStack.at(-1)?.after;
  const beforeRevisionBacking = revisionHistoryBacking(
    sessionSnapshot.revisionStoreId,
    sessionSnapshot.activeRevisionId,
  );
  const canSharePreviousSnapshot = Boolean(
    !beforeRevisionBacking
    && previousAfter?.bytes
    && sessionSnapshot.documentKey
    && previousAfter.documentKey === sessionSnapshot.documentKey
    && previousAfter.pageCount === beforePageCount,
  );
  const beforeHistoryBacking: Pick<
    HistoryState,
    'bytes' | 'revision' | 'activeRevisionId'
  > = beforeRevisionBacking ?? {
    bytes:
      canSharePreviousSnapshot && previousAfter?.bytes
        ? previousAfter.bytes
        : new Uint8Array(input.beforeBytes),
    activeRevisionId: sessionSnapshot.activeRevisionId,
  };

  assertDocumentMutationOwner(owner);
  assertMaterializedAnnotationSnapshot();
  // Journal preparation is asynchronous. Retain newer live ordinary Writer
  // edits rather than overwrite them with an earlier implicit snapshot.
  if (implicitWriterTransfer && useWriterV2Store.getState() !== writerSnapshot) {
    writerSnapshot = useWriterV2Store.getState();
    writerBefore = writerHistorySnapshot();
    writerElementsToCommit = writerElementsFor(writerSnapshot);
    beforeSnapshot.writer = writerSnapshot;
    // New assets remain live and are persisted by the existing Writer autosave.
    mergedWriterAssets = undefined;
  }
  try {input.assertPreparedOutputSource?.();}catch(error){throw new DocumentMutationTransactionError('prepare','Prepared output source changed; original retained.',error);}
  try {
    useSessionStore.getState().commitMutation({
      bytes: effectiveAfterBytes,
      pageCount: afterPageCount,
      documentKey: nextDocumentKey,
      activeRevisionId: publishedRevisionId,
      pageGraph: pageGraphForCommit
        ? rekeyPageGraph(pageGraphForCommit, nextDocumentKey)
        : null,
      selectedPages: input.nextSelectedPages,
      currentPage: typeof input.nextCurrentPage === 'number' ? input.nextCurrentPage : undefined,
    });

    if (input.nextAnnotations) {
      useAnnotationStore.getState().setAnnotations(annotationsToPersist);
    }
    if (nextDocumentKey !== sessionSnapshot.documentKey) {
      useAnnotationStore.setState({
        nativeDeletionTombstones: remappedTombstones,
        hydratedDocumentKey: nextDocumentKey,
        nativeIntegrity: { status: 'COMPLETE', documentKey: nextDocumentKey },
      });
    }

    if (writerElementsToCommit) {
      const currentWriter = useWriterV2Store.getState();
      const allowedIds = new Set(
        writerElementsToCommit.map((element) => element.id),
      );
      const selectedIds = currentWriter.selectedIds.filter((id) =>
        allowedIds.has(id)
      );
      const revision = rekeyPdfFlowWriterRevision(currentWriter, sessionSnapshot.documentKey, nextDocumentKey, afterPageCount,
        writerElementsToCommit);
      useWriterV2Store.setState({
        elements: writerElementsToCommit,
        ...revision,
        ...(mergedWriterAssets?{assetRecords:mergedWriterAssets.map(asset=>({...asset,documentFingerprint:revision?nextDocumentKey:(sessionSnapshot.documentKey??asset.documentFingerprint)}))}:{}),
        selectedIds,
        activeId:
          currentWriter.activeId && allowedIds.has(currentWriter.activeId)
            ? currentWriter.activeId
            : selectedIds.at(-1) ?? null,
        undoStack: [],
        redoStack: [],
        dirty: true,
        editingId: null,
      });
      if (revision) publishPdfFlowRevision(nextDocumentKey);
    }

    commitOcrPageState(ocrForCommit);
    if(engineeringSource&&engineeringNext&&useEngineeringStore.getState().current===engineeringAtStart.current){
      bindEngineeringRevision(engineeringNext,effectiveAfterBytes);
    }else if(engineeringSource){engineeringWarnings.push('Engineering data remains associated with the previous revision; newer edits were not overwritten.');}

    const sessionAfter = useSessionStore.getState();
    const afterRevisionBacking = revisionHistoryBacking(
      sessionAfter.revisionStoreId,
      sessionAfter.activeRevisionId,
    );
    const afterHistoryBacking: Pick<
      HistoryState,
      'bytes' | 'revision' | 'activeRevisionId'
    > = afterRevisionBacking ?? {
      bytes: new Uint8Array(effectiveAfterBytes),
      activeRevisionId: sessionAfter.activeRevisionId,
    };
    const annotationAfter = useAnnotationStore.getState();
    const writerAfter = writerHistorySnapshot();
    const ocrAfter = currentOcrPageState();

    if (recordHistory) {
      useHistoryStore.getState().push({
        id: transactionId,
        command: input.command,
        label: input.label,
        timestamp: transactionTimestamp,
        ...(input.command.groupId ? { groupId: input.command.groupId } : {}),
        before: {
          ...beforeHistoryBacking,
          pageCount: beforePageCount,
          pageGraph: sessionSnapshot.pageGraph
            ? clonePageGraph(sessionSnapshot.pageGraph)
            : null,
          documentKey: sessionSnapshot.documentKey,
          selectedPageIds: [...sessionSnapshot.selectedPageIds],
          selectedPages: [...sessionSnapshot.selectedPages],
          currentPageId: sessionSnapshot.viewState.currentPageId,
          currentPage: sessionSnapshot.viewState.currentPage,
          annotations: [...annotationSnapshot.annotations],
          pageCalibrations: annotationSnapshot.pageCalibrations,
          nativeDeletionTombstones: [...annotationSnapshot.nativeDeletionTombstones],
          writer: writerBefore,
          ocr: cloneOcrPageAnchoredState(ocrBefore),
          ...(engineeringSource?{engineering:engineeringSnapshot.current}:{}),
        },
        after: {
          ...afterHistoryBacking,
          pageCount: afterPageCount,
          pageGraph: sessionAfter.pageGraph
            ? clonePageGraph(sessionAfter.pageGraph)
            : null,
          documentKey: nextDocumentKey,
          selectedPageIds: [...sessionAfter.selectedPageIds],
          selectedPages: [...sessionAfter.selectedPages],
          currentPageId: sessionAfter.viewState.currentPageId,
          currentPage: sessionAfter.viewState.currentPage,
          annotations: [...annotationAfter.annotations],
          pageCalibrations: { ...annotationAfter.pageCalibrations },
          nativeDeletionTombstones: [...annotationAfter.nativeDeletionTombstones],
          writer: writerAfter,
          ocr: cloneOcrPageAnchoredState(ocrAfter),
          ...(engineeringSource?{engineering:captureEngineeringData(effectiveAfterBytes)??null}:{}),
        },
      });
    }

    if (!isDocumentSessionOwnerCurrent(owner)) throw new StaleDocumentMutationError();
    afterSnapshot=captureSnapshot();

    if (preparedJournal) {
      const committedTransaction =
        useHistoryStore.getState().peekUndo();
      if (
        !committedTransaction
        || committedTransaction.id !== transactionId
      ) {
        throw new Error(
          `Committed history transaction ${transactionId} is not the active undo head.`,
        );
      }

      attachHistoryJournalBarrierState({manifest:preparedJournal.manifest,transactionId,after:committedTransaction.after});

      try {
        if (!isDocumentSessionOwnerCurrent(owner)) throw new StaleDocumentMutationError();
        await publishHistoryJournalManifest(preparedJournal.store,preparedJournal.previousManifest,preparedJournal.manifest);
      } catch (error) {
        if(error instanceof HistoryPublicationConflict && isDocumentSessionOwnerCurrent(owner)){
          await retainStructuralHistory(preparedJournal,committedTransaction);
        }else throw toTransactionError('persistence','Document mutation history journal persistence failed',error);
      }
    }
    if (!isDocumentSessionOwnerCurrent(owner)) throw new StaleDocumentMutationError();
  } catch (error) {
    // Publication might have advanced our revision; session identity must
    // still match before restoring any old snapshots.
    if (!isDocumentSessionOwnerCurrent(owner)) throw new StaleDocumentMutationError();
    const failures:string[]=[];
    const restore=(label:string,apply:()=>void)=>{
      if(!isDocumentSessionOwnerCurrent(owner))throw new StaleDocumentMutationError();
      try{apply();}catch(cause){failures.push(label+': '+String(cause));}
    };
    const matching=(target:StructuralSnapshot)=>{
      const actual=captureSnapshot();
      return actual.session.workingBytes===target.session.workingBytes
        &&actual.session.documentKey===target.session.documentKey
        &&actual.session.activeRevisionId===target.session.activeRevisionId
        &&actual.session.pageCount===target.session.pageCount
        &&actual.session.pageGraph===target.session.pageGraph
        &&actual.annotations.annotations===target.annotations.annotations
        &&actual.annotations.nativeDeletionTombstones===target.annotations.nativeDeletionTombstones
        &&actual.annotations.pageCalibrations===target.annotations.pageCalibrations
        &&actual.annotations.nativeIntegrity===target.annotations.nativeIntegrity
        &&actual.annotations.hydratedDocumentKey===target.annotations.hydratedDocumentKey
        &&actual.writer.elements===target.writer.elements
        &&actual.writer.assetRecords===target.writer.assetRecords
        &&actual.writer.documentMeta===target.writer.documentMeta
        &&actual.writer.currentDocumentFingerprint===target.writer.currentDocumentFingerprint
        &&actual.ocr.documentFingerprint===target.ocr.documentFingerprint
        &&actual.ocr.result===target.ocr.result&&actual.ocr.corrections===target.ocr.corrections
        &&actual.ocr.regions===target.ocr.regions&&actual.ocr.reviewFocus===target.ocr.reviewFocus
        &&actual.engineering.current===target.engineering.current&&actual.engineering.bytes===target.engineering.bytes;
    };
    const restoreModels=(target:StructuralSnapshot)=>{
      restore('session',()=>useSessionStore.setState(target.session));
      restore('annotations',()=>{
        const live=useAnnotationStore.getState();
        const ids=new Set(target.annotations.annotations.map(annotation=>annotation.id));
        const selectedAnnotationIds=live.selectedAnnotationIds.filter(id=>ids.has(id));
        useAnnotationStore.setState({...target.annotations,clipboard:live.clipboard,
          clipboardDocumentKey:live.clipboardDocumentKey,clipboardPageSnapshot:live.clipboardPageSnapshot,
          selectedAnnotationIds,activeAnnotationId:live.activeAnnotationId&&ids.has(live.activeAnnotationId)?live.activeAnnotationId:selectedAnnotationIds[0]??null});
      });
      restore('Writer',()=>restoreWriterSnapshot(target.writer));
      restore('OCR',()=>useOcrStore.setState(target.ocr));
      restore('Engineering',()=>useEngineeringStore.setState(target.engineering));
      return matching(target);
    };
    const restoreCursor=(target:StructuralSnapshot)=>{
      restore('history',()=>useHistoryStore.setState(target.history));
      const live=useHistoryStore.getState();
      return live.undoStack===target.history.undoStack&&live.redoStack===target.history.redoStack
        &&live.baseTransactionId===target.history.baseTransactionId;
    };
    // Independent restoration of every store continues after a subscriber
    // error. Retry once if a subscriber changed a model during restoration.
    const restored=restoreModels(beforeSnapshot)||restoreModels(beforeSnapshot);
    if(restored&&(restoreCursor(beforeSnapshot)||restoreCursor(beforeSnapshot))&&matching(beforeSnapshot)){
      if(failures.length)warn('history','Structural rollback restored the original state despite subscriber errors',{failures});
      throw toTransactionError('commit','Document mutation commit failed and was rolled back',error);
    }
    // If rolling back cannot restore a coherent before-state, finish the
    // already materialized after-state rather than publishing the old cursor.
    if(afterSnapshot&&(restoreModels(afterSnapshot)||restoreModels(afterSnapshot))
      &&(restoreCursor(afterSnapshot)||restoreCursor(afterSnapshot))&&matching(afterSnapshot)){
      useSessionStore.getState().setDirty(true);
      const committed=afterSnapshot.history.undoStack.at(-1);
      if(preparedJournal&&committed?.id===transactionId)await retainStructuralHistory(preparedJournal,committed);
      warn('history','Completed structural edit retained after rollback failed',{failures,reason:String(error)});
      return {nextBytes:effectiveAfterBytes,nextPageCount:afterPageCount,nextDocumentKey,activeRevisionId:publishedRevisionId};
    }
    // Do not report success or install a historical cursor over a mixed
    // model. Retain the independently captured complete candidate if present.
    if(afterSnapshot&&preparedJournal){
      const committed=afterSnapshot.history.undoStack.at(-1);
      if(committed?.id===transactionId){
        // Archive the coherent candidate, but do not install its cursor as
        // the live journal while the working stores are not coherent.
        try{
          attachRetainedStructuralCheckpoint(preparedJournal,committed);
          await preparedJournal.store.retainRecoveryDraft?.(preparedJournal.previousManifest,preparedJournal.manifest);
        }catch(cause){failures.push('recovery: '+String(cause));}
      }
    }
    warn('history','Structural rollback could not restore a coherent snapshot',{failures,reason:String(error)});
    useToastStore.getState().addToast({type:'info',title:'Structural recovery incomplete',message:'The working model and available recovery versions were retained. Save an editable recovery copy before closing.',duration:15000});
    throw new DocumentMutationTransactionError('commit','Structural rollback incomplete; working model retained without claiming a restored cursor',error);
  }

  // Keep V3 publication revision-scoped and after successful PDF/history
  // publication. No project state is written on a rolled-back transaction.
  revisionLease?.release();
  if(v3&&v3Source&&sourceRevision&&preparedV3){
    if(!v3.sameEngineeringRevision(v3Source,sourceRevision))engineeringWarnings.push('Canvas V3 source changed during the operation; the captured revision was transferred and newer source edits remain in the original revision.');
    try{engineeringWarnings.push(...v3.installPreparedEngineeringRevision(preparedV3));}
    catch(error){engineeringWarnings.push('Canvas V3 live installation incomplete; staged graph can be reopened: '+String(error));}
  }else if(v3Source)engineeringWarnings.push('Canvas V3 graph remains available in the original revision; the current geometry could not be transferred.');
  if(engineeringWarnings.length){
    warn('history','Engineering dependency transfer advisory',{warnings:engineeringWarnings});
    useToastStore.getState().addToast({type:'info',title:'Engineering transfer advisory',message:engineeringWarnings.join(' '),duration:10000});
  }
  return {
    nextBytes: effectiveAfterBytes,
    nextPageCount: afterPageCount,
    nextDocumentKey,
    activeRevisionId: publishedRevisionId,
  };
  } finally {
    revisionLease?.release();
  }
}

type PreparedStructuralHistory=NonNullable<Awaited<ReturnType<typeof prepareHistoryJournalMutation>>>;
function attachRetainedStructuralCheckpoint(prepared:PreparedStructuralHistory,transaction:Transaction):void{
  const manifest=prepared.manifest,transactionId=transaction.id;
  // Additional full checkpoints are needed only for recovered revisions,
  // not for every normal structural operation.
  if(!manifest.checkpoints.some(checkpoint=>checkpoint.transactionId===transactionId)){
    const entry=manifest.entries.find(entry=>entry.transactionId===transactionId);
    if(!entry)throw new Error('Structural recovery transaction is missing.');
    manifest.checkpoints.push({checkpointId:manifest.journalId+':periodic:'+transactionId,kind:'PERIODIC',revision:entry.afterRevision,createdAt:entry.createdAt,transactionId});
  }
  attachHistoryJournalBarrierState({manifest,transactionId,after:transaction.after});
}
async function retainStructuralHistory(prepared:PreparedStructuralHistory,transaction:Transaction):Promise<void>{
  attachRetainedStructuralCheckpoint(prepared,transaction);
  retainVolatileHistoryManifest(prepared.store,prepared.previousManifest,prepared.manifest);
  const persisted=await persistVolatileHistoryManifest(prepared.store.id,prepared.manifest.journalId);
  useToastStore.getState().addToast({type:'info',title:'Structural edit retained',message:persisted?'The working revision and independent history recovery were retained.':'The working revision and undo history remain in this session; save an editable copy before closing.',duration:15000});
}

export function isDocumentMutationTransactionError(
  error: unknown,
): error is DocumentMutationTransactionError {
  return error instanceof DocumentMutationTransactionError;
}
