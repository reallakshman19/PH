import {withNativeResourceOperation,hasNativeResourceReferences} from '@/core/pdf-annotations/nativeClipboardSource';
import { v4 as uuidv4 } from 'uuid';

import {
  enqueueDocumentOperation,
} from '@/core/commands/documentOperationQueue';
import { useSessionStore } from '@/core/session/store';
import {
  captureDocumentMutationOwner as captureMutationOwner,
  isDocumentMutationOwnerCurrent as isMutationOwnerCurrent,
  type DocumentMutationOwner as MutationOwner,
} from '@/core/session/mutationOwner';
import {
  prepareHistoryJournalStateTransaction,
} from './journal/appendStateTransaction';
import { useHistoryStore } from './store';
import { retainVolatileHistoryManifest, hasVolatileHistory, persistVolatileHistoryManifest, publishHistoryJournalManifest, HistoryPublicationConflict } from './journal/registry';
import { useAnnotationStore } from '@/core/annotations/store';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import { materializePdfCommand } from '@/core/commands/types';
import { createHistoryCheckpointAsync } from './journal/stateCheckpointClient';
import { cloneHistoryJournalManifest } from './journal/types';
import type { HistoryState } from './types';
import { warn } from '@/core/logger/service';
import { useToastStore } from '@/core/toast/store';
import {
  buildStateHistoryTransaction, writerHistoryState,
  type RecordStateTransactionInput, type StateHistorySnapshot,
} from './stateTransaction';

export interface CommitDurableStateTransactionInput
extends RecordStateTransactionInput {
  apply: () => void | Promise<void>;
  rollback: () => void | Promise<void>;
  /** Keep a successfully applied production edit if only its journal write fails. */
  recoverJournalWrite?: boolean;
  /** Optional actual-state reader for host mutations using external stores. */
  readCurrentState?: () => StateHistorySnapshot;
}

export type DurableStateMutationFactory = () =>
  | CommitDurableStateTransactionInput
  | null
  | Promise<CommitDurableStateTransactionInput | null>;

/**
 * A queued state edit owns the editing session and the coordinate/revision
 * basis it was invoked against, not whichever document happens to be active
 * when the queue drains. A reopen of identical bytes is a different session.
 */
export class StaleDurableStateMutationError extends Error {
  constructor() {
    super('State transaction belongs to a stale document session or revision.');
    this.name = 'StaleDurableStateMutationError';
  }
}

function assertMutationOwner(owner: MutationOwner): void {
  if (!isMutationOwnerCurrent(owner)) {
    throw new StaleDurableStateMutationError();
  }
}

export async function commitDurableStateTransaction(
  input: CommitDurableStateTransactionInput,
): Promise<boolean> {
  const owner = captureMutationOwner();
  return enqueueDocumentOperation(() => {
    assertMutationOwner(owner);
    return commitDurableStateTransactionWithinQueue(input, owner);
  });
}

export async function commitDurableStateMutation(
  factory: DurableStateMutationFactory,
): Promise<boolean> {
  const owner = captureMutationOwner();
  return enqueueDocumentOperation(async () => {
    assertMutationOwner(owner);
    const input = await factory();
    assertMutationOwner(owner);
    if (!input) return false;

    return commitDurableStateTransactionWithinQueue(input, owner);
  });
}

function commitDurableStateTransactionWithinQueue(input:CommitDurableStateTransactionInput,owner:MutationOwner):Promise<boolean>{
  const work=()=>commitOwnedStateTransaction(input,owner);
  return hasNativeResourceReferences(input.before.annotations)||hasNativeResourceReferences(input.after.annotations)?withNativeResourceOperation(work):work();
}
async function commitOwnedStateTransaction(
  input: CommitDurableStateTransactionInput,
  owner: MutationOwner,
): Promise<boolean> {
  assertMutationOwner(owner);
  const sessionSnapshot =
    useSessionStore.getState();
  const historyBefore =
    useHistoryStore.getState();
  const transactionId = uuidv4();
  const timestamp = Date.now();

  const transaction =
    buildStateHistoryTransaction(
      input,
      {
        transactionId,
        timestamp,
        session: sessionSnapshot,
      },
    );

  if (!transaction) return false;

  const preparedJournal =
    await prepareHistoryJournalStateTransaction({
      journalStoreId:
        sessionSnapshot.historyJournalStoreId,
      journalId:
        sessionSnapshot.historyJournalId,
      revisionStoreId:
        sessionSnapshot.revisionStoreId,
      revisionId:
        sessionSnapshot.activeRevisionId,
      transactionId,
      currentTransactionId:
        historyBefore.undoStack.at(-1)?.id
        ?? historyBefore.baseTransactionId
        ?? null,
      command: input.command,
      before: transaction.before,
      after: transaction.after,
      createdAt: new Date(
        timestamp,
      ).toISOString(),
      recoverReadFailure:input.recoverJournalWrite,
    });

  assertMutationOwner(owner);
  assertSessionUnchanged(sessionSnapshot);
  assertHistoryUnchanged(historyBefore);

  const historySnapshot = {
    baseTransactionId:historyBefore.baseTransactionId??null,
    undoStack: [...historyBefore.undoStack],
    redoStack: [...historyBefore.redoStack],
    retainedBytes: historyBefore.retainedBytes,
    droppedTransactions:
      historyBefore.droppedTransactions,
    lastTrimReason: historyBefore.lastTrimReason,
    overBudget: historyBefore.overBudget,
  };

  let applyStarted = false;
  try {
    assertMutationOwner(owner);
    applyStarted = true;
    // Production store callbacks apply synchronously. Do not introduce an
    // await between applying them and publishing their history cursor.
    const applied = input.apply();
    if (applied) await applied;
    assertMutationOwner(owner);

    useHistoryStore
      .getState()
      .push(transaction);

    if (preparedJournal) {
      try {
        if(preparedJournal.recoveredRead)throw new Error('Primary journal read unavailable; recover against last confirmed cursor.');
        await publishHistoryJournalManifest(preparedJournal.store,preparedJournal.previousManifest,preparedJournal.manifest);
      } catch (cause) {
        assertMutationOwner(owner);
        if (!input.recoverJournalWrite && !(cause instanceof HistoryPublicationConflict)) throw cause;
        const alreadyRecovering = hasVolatileHistory(sessionSnapshot.historyJournalStoreId, sessionSnapshot.historyJournalId);
        retainVolatileHistoryManifest(preparedJournal.store, preparedJournal.previousManifest, preparedJournal.manifest);
        const persisted = await persistVolatileHistoryManifest(preparedJournal.store.id, preparedJournal.manifest.journalId);
        warn('history', persisted ? 'Edit retained with independent history recovery' : 'Edit retained with session-only history', { commandId: input.command.id, reason: String(cause) });
        if (isMutationOwnerCurrent(owner) && (!alreadyRecovering || !persisted)) useToastStore.getState().addToast({
          type: 'info', title: 'Edit retained — history storage unavailable',
          message: persisted
            ? 'Undo history is retained in this session and an independent local recovery draft. It will be reconciled when primary storage is available.'
            : 'Undo history is retained in this session; save an editable copy before closing. Independent history storage is unavailable.',
          duration: 15000,
        });
      }
    }

    assertMutationOwner(owner);
    return true;
  } catch (error) {
    // A save that was already started belongs to the old journal. Never
    // restore old snapshots or execute old rollback callbacks in a new
    // editing session, even when the old journal write rejects late.
    if (!isMutationOwnerCurrent(owner)) {
      throw new StaleDurableStateMutationError();
    }
    let rollbackError: unknown = null;

    if (applyStarted) {
      try {
        const rolledBack = input.rollback();
        if (rolledBack) await rolledBack;
      } catch (caughtRollbackError) {
        rollbackError = caughtRollbackError;
      }
    }

    assertMutationOwner(owner);
    const restoreDirtyFlags=()=>useSessionStore.setState({
      isDirty:sessionSnapshot.isDirty,isDocumentDirty:sessionSnapshot.isDocumentDirty,
      isReviewDirty:sessionSnapshot.isReviewDirty,isSessionDirty:sessionSnapshot.isSessionDirty,
    });
    if (!rollbackError) {
      restoreDirtyFlags();
      useHistoryStore.setState(historySnapshot);
    } else {
      // A thrown rollback is not proof that its state was restored. Reconcile
      // the actual model before publishing any cursor. Selection is transient.
      const annotationState=useAnnotationStore.getState();
      const actual=input.readCurrentState?.()??{
        annotations:annotationState.annotations,pageCalibrations:annotationState.pageCalibrations,
        nativeDeletionTombstones:annotationState.nativeDeletionTombstones,
        writer:writerHistoryState(useWriterV2Store.getState()),
      };
      const primaryReason=String(error);
      const rollbackReason=String(rollbackError);
      if(sameDurableContent(actual,transaction.before)){
        restoreDirtyFlags();
        useHistoryStore.setState(historySnapshot);
        throw new Error(`State transaction failed (${primaryReason}); rollback reported an error but the model matches the original state (${rollbackReason}).`);
      }
      const complete=sameDurableContent(actual,transaction.after);
      useSessionStore.getState().setDirty(true);
      // Partial effects are a recovery snapshot, not a newly issued native
      // deletion or edit. Empty affected IDs prevent authority escalation.
      const recoveryCommand=complete?input.command:materializePdfCommand(
        input.command.type==='WRITER_CHANGE'
          ? {type:'WRITER_CHANGE',payload:{action:'Retain partially applied Writer state',elementIds:[]}}
          : {type:'ANNOTATION_CHANGE',payload:{action:'Retain partially applied annotation state',annotationIds:[]}},
        'system',input.command.documentKey,
      );
      const surviving=complete?transaction:buildStateHistoryTransaction({
        command:recoveryCommand,label:'Retain partially applied state',before:input.before,after:actual,
      },{transactionId,timestamp,session:sessionSnapshot});
      if(!surviving)throw new Error(`State transaction and rollback failed; live changes retained, history could not be reconciled: ${rollbackReason}`);
      useHistoryStore.setState(historySnapshot);
      useHistoryStore.getState().push(surviving);
      let persisted=false;
      if(preparedJournal){
        try{
          const manifest=complete?preparedJournal.manifest:cloneHistoryJournalManifest(preparedJournal.manifest);
          if(!complete){
            const entry=manifest.entries.find(item=>item.transactionId===transactionId);
            const checkpoint=manifest.checkpoints.find(item=>item.transactionId===transactionId&&item.kind==='BARRIER');
            if(!entry||!checkpoint)throw new Error('Prepared recovery checkpoint missing.');
            entry.command=recoveryCommand;
            delete entry.nativeMutations;
            checkpoint.statePayload=await createHistoryCheckpointAsync(surviving.after);
          }
          assertMutationOwner(owner);
          retainVolatileHistoryManifest(preparedJournal.store,preparedJournal.previousManifest,manifest);
          persisted=await persistVolatileHistoryManifest(preparedJournal.store.id,manifest.journalId);
        }catch(cause){warn('history','Rollback reconciliation remains in session',{reason:String(cause)});}
      }
      assertMutationOwner(owner);
      const message=complete?'Applied edit retained after rollback failure.':'Partial edit retained; undo now describes the surviving model.';
      warn('history',message,{primaryReason,rollbackReason,persisted});
      useToastStore.getState().addToast({type:'info',title:'History recovery',message:message+
        (persisted?' Independent recovery draft saved.':' Save an editable recovery copy before closing.'),duration:15000});
      if(complete)return true;
      throw new Error(`${message} ${primaryReason}; rollback: ${rollbackReason}`);
    }

    throw error;
  }
}

function sameDurableContent(actual:StateHistorySnapshot,expected:HistoryState):boolean{
  const model=(value:StateHistorySnapshot|HistoryState)=>({annotations:value.annotations,
    pageCalibrations:value.pageCalibrations??{},nativeDeletionTombstones:value.nativeDeletionTombstones??[],
    writer:{documentMode:value.writer?.documentMode,elements:value.writer?.elements??[]}});
  return JSON.stringify(model(actual))===JSON.stringify(model(expected));
}

function assertSessionUnchanged(
  snapshot: ReturnType<typeof useSessionStore.getState>,
): void {
  const current = useSessionStore.getState();

  for (const key of [
    'documentKey',
    'revisionStoreId',
    'activeRevisionId',
    'historyJournalStoreId',
    'historyJournalId',
  ] as const) {
    if (current[key] !== snapshot[key]) {
      throw new Error(
        `State transaction session changed during durable preparation: ${key}.`,
      );
    }
  }
}


function assertHistoryUnchanged(
  snapshot: ReturnType<typeof useHistoryStore.getState>,
): void {
  const current = useHistoryStore.getState();

  if (
    current.undoStack !== snapshot.undoStack
    || current.redoStack !== snapshot.redoStack
  ) {
    throw new Error(
      'State transaction history changed during durable preparation.',
    );
  }
}