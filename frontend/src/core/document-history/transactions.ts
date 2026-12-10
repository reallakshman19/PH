import { saveAnnotations } from '../annotations/persistence';
import { deletionKey, isNativeAnnotationLoadPending, isValidNativeDeletionTombstone } from '../annotations/nativeIntegrity';
import { normalizeAnnotationPageAnchors } from '../annotations/pageAnchor';
import { useAnnotationStore } from '../annotations/store';
import { enqueueDocumentOperation } from '../commands/documentOperationQueue';
import { documentBus } from '../events/bus';
import { materializeDocumentSource } from '../document-source/materialize';
import { clonePageGraph, physicalIndexForPageId } from '../pages/pageGraph';
import { resolveWorkingRevisionStore } from '../revision-store/registry';
import { useSessionStore } from '../session/store';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent, isDocumentSessionOwnerCurrent } from '../session/mutationOwner';
import { useWriterV2Store } from '../writer-v2/writerV2Store';
import { publishPdfFlowRevision, rekeyPdfFlowWriterRevision } from '../writer-v2/persistence/writerFlowRevision';
import { normalizeWriterPageAnchors } from '../writer-v2/writerPageAnchor';
import {
  cloneOcrPageAnchoredState,
  normalizeOcrPageAnchoredState,
} from '../ocr/ocrPageAnchor';
import { recomputeOcrDerivedState, useOcrStore } from '../ocr/ocrStore';
import {bindEngineeringRevision,useEngineeringStore} from '../engineering-workspace/store';
import { useHistoryStore } from './store';
import { retainVolatileHistoryManifest, hasVolatileHistory, publishHistoryJournalManifest, persistVolatileHistoryManifest, HistoryPublicationConflict } from './journal/registry';
import { warn } from '@/core/logger/service';
import {
  prepareHistoryJournalNavigation,
} from './journal/navigation';
import type { HistoryState, Transaction } from './types';
import { reuseIdenticalHistoryBytes } from './historyPdfContinuity';

async function persistHistoryState(state: HistoryState): Promise<void> {
  if (!state.documentKey) return;
  const annotations = normalizeAnnotationPageAnchors(
    state.annotations,
    state.pageGraph,
  );
  await saveAnnotations(state.documentKey, annotations, {
    nativeDeletionTombstones: useAnnotationStore.getState().nativeDeletionTombstones,
  });
}

async function resolveHistoryPdfBytes(
  state: HistoryState,
): Promise<{ bytes: Uint8Array; activeRevisionId: string | null }> {
  if (state.revision) {
    if (
      state.activeRevisionId
      && state.activeRevisionId !== state.revision.revisionId
    ) {
      throw new Error(
        'History revision locator does not match activeRevisionId.',
      );
    }
    if (
      state.documentKey
      && state.documentKey !== state.revision.revisionId
    ) {
      throw new Error(
        'History revision locator does not match documentKey.',
      );
    }

    const activeStoreId =
      useSessionStore.getState().revisionStoreId;
    if (activeStoreId !== state.revision.storeId) {
      throw new Error(
        `History revision store ${state.revision.storeId} does not match active session store ${activeStoreId ?? '(none)'}.`,
      );
    }

    const store = resolveWorkingRevisionStore(
      state.revision.storeId,
    );
    if (!store) {
      throw new Error(
        `WorkingRevisionStore ${state.revision.storeId} is not registered for history restore.`,
      );
    }

    const source = await store.open(
      state.revision.revisionId,
    );
    return {
      bytes: await materializeDocumentSource(source),
      activeRevisionId: state.revision.revisionId,
    };
  }

  if (!state.bytes) {
    throw new Error(
      'History state has neither a revision locator nor inline PDF bytes.',
    );
  }

  return {
    bytes: state.bytes,
    activeRevisionId: state.activeRevisionId ?? null,
  };
}

function restoreHistoryState(
  state: HistoryState,
  pdf: { bytes: Uint8Array; activeRevisionId: string | null },
  preserveWriterGeometryRevision = false,
): void {
  const session = useSessionStore.getState();
  const currentPageId = session.viewState.currentPageId;
  const livePageIndex = state.pageGraph && currentPageId
    ? physicalIndexForPageId(state.pageGraph, currentPageId) : -1;
  const currentPage = livePageIndex >= 0 ? livePageIndex + 1 : state.currentPage;

  const bytes = reuseIdenticalHistoryBytes(
    { bytes: session.workingBytes, documentKey: session.documentKey, revisionId: session.activeRevisionId },
    { bytes: pdf.bytes, documentKey: state.documentKey, revisionId: pdf.activeRevisionId },
  );
  session.commitMutation({
    bytes,
    pageCount: state.pageCount,
    documentKey: state.documentKey ?? session.documentKey ?? 'restored',
    activeRevisionId: pdf.activeRevisionId,
    pageGraph: state.pageGraph ? clonePageGraph(state.pageGraph) : null,
    selectedPageIds: state.selectedPageIds.length > 0 ? state.selectedPageIds : undefined,
    selectedPages: state.selectedPages.length > 0 ? state.selectedPages : undefined,
    currentPageId: state.currentPageId ?? undefined,
    currentPage,
  });

  useAnnotationStore.getState().setAnnotations(
    normalizeAnnotationPageAnchors(state.annotations, state.pageGraph),
    state.pageCalibrations,
  );
  // The annotation array alone does not carry permission to delete /Annots.
  // Restore the original, immutable command identity captured by the action
  // being undone/redone. Never synthesize a command from a missing model row.
  if (state.nativeDeletionTombstones) {
    const present = new Set(useAnnotationStore.getState().annotations
      .filter((item) => item.data.nativeSourceRef && !item.data.nativeCopySource)
      .map((item) => JSON.stringify([item.pageNumber, item.data.nativeSourceRef])));
    const validated = state.nativeDeletionTombstones.filter((item) =>
      isValidNativeDeletionTombstone(item)
      && item.sourceRevision === state.documentKey
      && state.pageGraph?.pages[item.pageNumber - 1]?.pageId === item.pageId
      && !present.has(deletionKey(item)));
    const malformed = validated.length !== state.nativeDeletionTombstones.length;
    useAnnotationStore.setState({
      nativeDeletionTombstones: validated.map((item) => ({ ...item })),
      ...(malformed ? {
        nativeIntegrity: {
          status: 'INCOMPLETE',
          documentKey: state.documentKey ?? null,
          reason: 'Native deletion history ownership could not be verified',
        },
      } : {}),
    });
  }

  if (state.writer) {
    const writerElements =
      state.writer.documentMode === 'blankDocument'
        ? state.writer.elements.map((element) => ({
            ...element,
            rect: { ...element.rect },
            style: { ...element.style },
          }))
        : normalizeWriterPageAnchors(
            state.writer.elements,
            state.pageGraph,
          );

    const key = useSessionStore.getState().documentKey;
    const flowRevision = key && state.writer.documentMode !== 'blankDocument'
      ? rekeyPdfFlowWriterRevision(useWriterV2Store.getState(), session.documentKey, key, state.pageCount, writerElements, preserveWriterGeometryRevision||useWriterV2Store.getState().assetRecords.length>0) : null;
    useWriterV2Store.setState({
      elements: writerElements,
      ...flowRevision,
      selectedIds: [...state.writer.selectedIds],
      activeId: state.writer.activeId,
      undoStack: [],
      redoStack: [],
      dirty: true,
      editingId: null,
    });
    if (flowRevision && key) publishPdfFlowRevision(key);
  }

  if (state.ocr) {
    const currentOcr = useOcrStore.getState();
    const restoredOcr = normalizeOcrPageAnchoredState(
      cloneOcrPageAnchoredState(state.ocr),
      state.pageGraph,
    );
    useOcrStore.setState(
      recomputeOcrDerivedState({
        ...currentOcr,
        ...restoredOcr,
        activeJobId: null,
        jobs: [],
        dirty: true,
        lastUpdatedAt: new Date().toISOString(),
      }),
    );
  }

  if(state.engineering!==undefined)bindEngineeringRevision(state.engineering,bytes);
  documentBus.emit({ type: 'DOCUMENT_REPLACED' });
}

function captureHistoryRestoreSnapshot() {
  const history = useHistoryStore.getState();
  return {
    session: useSessionStore.getState(),
    annotations: useAnnotationStore.getState(),
    writer: useWriterV2Store.getState(),
    ocr: useOcrStore.getState(),
    engineering:useEngineeringStore.getState(),
    history: {
      baseTransactionId:history.baseTransactionId??null,
      undoStack: [...history.undoStack],
      redoStack: [...history.redoStack],
      retainedBytes: history.retainedBytes,
      droppedTransactions:
        history.droppedTransactions,
      lastTrimReason: history.lastTrimReason,
      overBudget: history.overBudget,
    },
  };
}

function restoreHistoryRestoreSnapshot(
  snapshot: ReturnType<typeof captureHistoryRestoreSnapshot>,
): void {
  const failures:string[]=[];
  const restore=(label:string,work:()=>void)=>{try{work();}catch(cause){failures.push(label+': '+String(cause));}};
  const matching=()=>{const session=useSessionStore.getState(),annotations=useAnnotationStore.getState(),writer=useWriterV2Store.getState(),ocr=useOcrStore.getState();
    return session.workingBytes===snapshot.session.workingBytes&&session.activeRevisionId===snapshot.session.activeRevisionId
      &&session.documentKey===snapshot.session.documentKey&&session.pageGraph===snapshot.session.pageGraph
      &&annotations.annotations===snapshot.annotations.annotations&&annotations.nativeDeletionTombstones===snapshot.annotations.nativeDeletionTombstones
      &&annotations.pageCalibrations===snapshot.annotations.pageCalibrations&&writer.elements===snapshot.writer.elements
      &&writer.assetRecords===snapshot.writer.assetRecords&&writer.documentMeta===snapshot.writer.documentMeta
      &&ocr.result===snapshot.ocr.result&&ocr.corrections===snapshot.ocr.corrections&&ocr.regions===snapshot.ocr.regions
      &&useEngineeringStore.getState().current===snapshot.engineering.current&&useEngineeringStore.getState().bytes===snapshot.engineering.bytes;
  };
  const models=()=>{
    restore('session',()=>useSessionStore.setState(snapshot.session));
    restore('annotations',()=>useAnnotationStore.setState(snapshot.annotations));
    restore('Writer',()=>useWriterV2Store.setState(snapshot.writer));
    restore('OCR',()=>useOcrStore.setState(snapshot.ocr));
    restore('Engineering',()=>useEngineeringStore.setState(snapshot.engineering));
    return matching();
  };
  if(!(models()||models()))throw new Error('History navigation rollback incomplete; working models retained.');
  restore('history',()=>useHistoryStore.setState(snapshot.history));
  const history=useHistoryStore.getState();
  if(history.undoStack!==snapshot.history.undoStack||history.redoStack!==snapshot.history.redoStack
    ||history.baseTransactionId!==snapshot.history.baseTransactionId||!matching())throw new Error('History navigation cursor rollback incomplete.');
  restore('notification',()=>documentBus.emit({ type: 'DOCUMENT_REPLACED' }));
  if(failures.length)warn('history','Navigation rollback restored state with subscriber warnings',{failures});
}

async function applyHistoryDirection(
  direction: 'undo' | 'redo',
): Promise<boolean> {
  const owner = captureDocumentMutationOwner();
  const canRestore = () => isDocumentSessionOwnerCurrent(owner)
    && !isNativeAnnotationLoadPending(
      useAnnotationStore.getState().nativeIntegrity,
      useSessionStore.getState().documentKey,
    );
  if (!canRestore()) return false;
  return enqueueDocumentOperation(async () => {
    if (!canRestore()) return false;
    const queuedOwner = captureDocumentMutationOwner();
    const history = useHistoryStore.getState();
    const candidate = direction === 'undo'
      ? history.peekUndo()
      : history.peekRedo();

    if (!candidate) return false;

    const target = direction === 'undo'
      ? candidate.before
      : candidate.after;

    // Resolve/materialize and prepare journal navigation before mutating
    // application or history state.
    const targetPdf = await resolveHistoryPdfBytes(target);
    const currentSession = useSessionStore.getState();
    const targetRevisionId =
      target.revision?.revisionId
      ?? target.activeRevisionId
      ?? null;
    const preparedJournal =
      await prepareHistoryJournalNavigation({
        journalStoreId:
          currentSession.historyJournalStoreId,
        journalId: currentSession.historyJournalId,
        revisionStoreId:
          currentSession.revisionStoreId,
        currentRevisionId:
          currentSession.activeRevisionId,
        targetRevisionId,
        direction,
        transactionId: candidate.id,
      });
    if (!canRestore() || !isDocumentMutationOwnerCurrent(queuedOwner)) return false;
    const restoreSnapshot = captureHistoryRestoreSnapshot();

    try {
      // Restore first, persist dependent state, move the in-memory stack, then
      // atomically replace durable journal metadata. Any failure rolls
      // session/dependent/history stores back to the pre-navigation snapshot.
      const type = candidate.command?.type as string | undefined;
      restoreHistoryState(target, targetPdf, type === 'CROP_PAGES' || type === 'RESIZE_PAGES');
      await persistHistoryState(target);

      const transaction: Transaction | null = direction === 'undo'
        ? useHistoryStore.getState().undo()
        : useHistoryStore.getState().redo();

      if (!transaction || transaction.id !== candidate.id) {
        restoreHistoryRestoreSnapshot(restoreSnapshot);
        return false;
      }

      if (preparedJournal) {
        try {
          await publishHistoryJournalManifest(preparedJournal.store,preparedJournal.previousManifest,preparedJournal.manifest);
        } catch (cause) {
          if (!canRestore()
            || (!hasVolatileHistory(currentSession.historyJournalStoreId, currentSession.historyJournalId)
              && !(cause instanceof HistoryPublicationConflict))) throw cause;
          retainVolatileHistoryManifest(preparedJournal.store, preparedJournal.previousManifest, preparedJournal.manifest);
          const persisted=await persistVolatileHistoryManifest(preparedJournal.store.id,preparedJournal.manifest.journalId);
          warn('history', 'Undo/redo retained in recovery history', { direction, reason: String(cause),persisted });
        }
      }

      return true;
    } catch (error) {
      if (isDocumentSessionOwnerCurrent(queuedOwner)) restoreHistoryRestoreSnapshot(restoreSnapshot);
      throw error;
    }
  });
}

export function applyUndo(): Promise<boolean> {
  return applyHistoryDirection('undo');
}

export function applyRedo(): Promise<boolean> {
  return applyHistoryDirection('redo');
}
