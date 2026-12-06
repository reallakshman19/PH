import type { PdfCommand } from '@/core/commands/types';
import { issuedNativeMutations } from '@/core/annotations/nativeIntegrity';
import {
  classifyHistoryReplayability,
} from '../replayability';
import type { HistoryState } from '../types';
import {
  resolveHistoryJournalStore,
  lastConfirmedHistoryManifest,
  rememberConfirmedHistoryManifest,
  hasVolatileHistory,
} from './registry';
import type {
  HistoryJournalStore,
} from './store';
import { createHistoryCheckpointAsync } from './stateCheckpointClient';
import {snapshotHistoryCheckpoint} from './stateCheckpoint';
import {
  assertHistoryJournalManifest,
  forkHistoryJournalManifest,
  resolveHistoryJournalActiveTransactionId,
  type HistoryJournalManifest,
  type HistoryJournalRevisionRef,
} from './types';
import {
  truncateAbandonedTail,
} from './appendMutation';

export interface PrepareHistoryJournalStateTransactionInput {
  journalStoreId: string | null;
  journalId: string | null;
  revisionStoreId: string | null;
  revisionId: string | null;
  transactionId: string;
  currentTransactionId: string | null;
  command: PdfCommand;
  before: HistoryState;
  after: HistoryState;
  createdAt?: string;
  recoverReadFailure?: boolean;
}

export interface PreparedHistoryJournalStateTransaction {
  store: HistoryJournalStore;
  manifest: HistoryJournalManifest;
  previousManifest: HistoryJournalManifest;
  recoveredRead?: boolean;
}

export async function prepareHistoryJournalStateTransaction(
  input: PrepareHistoryJournalStateTransactionInput,
): Promise<PreparedHistoryJournalStateTransaction | null> {
  if (!input.journalStoreId && !input.journalId) {
    return null;
  }
  if (!input.journalStoreId || !input.journalId) {
    throw new Error(
      'History journal store and journal identity must be provided together.',
    );
  }
  if (!input.revisionStoreId || !input.revisionId) {
    throw new Error(
      'Journaled state transaction requires an immutable revision identity.',
    );
  }
  if (
    input.command.type !== 'ANNOTATION_CHANGE'
    && input.command.type !== 'WRITER_CHANGE'
  ) {
    throw new Error(
      `Command ${input.command.type} is not a state-only history command.`,
    );
  }

  const classification =
    classifyHistoryReplayability(input.command);
  if (
    classification.disposition
      !== 'CHECKPOINT_REQUIRED'
    || !classification.barriers.some(
      (barrier) =>
        barrier.code
        === 'DESCRIPTIVE_STATE_COMMAND',
    )
  ) {
    throw new Error(
      `State-only command ${input.command.type} must require a descriptive-state checkpoint.`,
    );
  }

  const store = resolveHistoryJournalStore(
    input.journalStoreId,
  );
  if (!store) {
    throw new Error(
      `HistoryJournalStore ${input.journalStoreId} is not registered.`,
    );
  }

  let current:HistoryJournalManifest|null;
  let recoveredRead=false;
  try {
    current=await store.load(input.journalId);
  }catch(cause){
    if(!input.recoverReadFailure)throw cause;
    current=lastConfirmedHistoryManifest(store,input.journalId);
    if(!current)throw cause;
    recoveredRead=true;
  }
  const matchesCursor=(value:HistoryJournalManifest|null)=>Boolean(value
    &&value.revisionStoreId===input.revisionStoreId&&value.activeRevisionId===input.revisionId
    &&resolveHistoryJournalActiveTransactionId(value)===input.currentTransactionId);
  // A competing publication can advance the primary before this edit even
  // starts. Reuse only our last confirmed, exact local cursor as the recovery
  // baseline; never treat another tab's newer state as our own.
  if(input.recoverReadFailure&&!matchesCursor(current)&&!hasVolatileHistory(store.id,input.journalId)){
    const confirmed=lastConfirmedHistoryManifest(store,input.journalId);
    if(confirmed&&matchesCursor(confirmed)){current=confirmed;recoveredRead=true;}
  }
  if (!current) {
    throw new Error(
      `History journal ${input.journalId} does not exist.`,
    );
  }
  assertHistoryJournalManifest(current);

  if (current.revisionStoreId !== input.revisionStoreId) {
    throw new Error(
      `History journal revision store ${current.revisionStoreId} does not match active revision store ${input.revisionStoreId}.`,
    );
  }
  if (current.activeRevisionId !== input.revisionId) {
    throw new Error(
      `History journal active revision ${current.activeRevisionId} does not match state transaction revision ${input.revisionId}.`,
    );
  }
  const activeTransactionId =
    resolveHistoryJournalActiveTransactionId(
      current,
    );
  if (
    activeTransactionId
    !== input.currentTransactionId
  ) {
    throw new Error(
      `History journal active transaction ${activeTransactionId ?? '(origin)'} does not match in-memory history cursor ${input.currentTransactionId ?? '(origin)'}.`,
    );
  }

  current=forkHistoryJournalManifest(current);
  if(!recoveredRead&&!hasVolatileHistory(store.id,input.journalId))rememberConfirmedHistoryManifest(store,current);

  const createdAt =
    input.createdAt ?? new Date().toISOString();
  const revision: HistoryJournalRevisionRef = {
    storeId: input.revisionStoreId,
    revisionId: input.revisionId,
  };
  const statePayload = snapshotHistoryCheckpoint(await createHistoryCheckpointAsync(input.after));
  const manifest =
    forkHistoryJournalManifest(current);

  truncateAbandonedTail(manifest);

  manifest.entries.push({
    entryId:
      `${input.journalId}:entry:${input.transactionId}`,
    transactionId: input.transactionId,
    command: input.command,
    nativeMutations: issuedNativeMutations(input.command,
      input.before.annotations, input.after.annotations,
      input.after.nativeDeletionTombstones ?? []),
    disposition: classification.disposition,
    barriers: classification.barriers.map(
      (barrier) => ({
        ...barrier,
        ...(barrier.resourceIds
          ? {
              resourceIds: [
                ...barrier.resourceIds,
              ],
            }
          : {}),
        ...(barrier.contextKeys
          ? {
              contextKeys: [
                ...barrier.contextKeys,
              ],
            }
          : {}),
      }),
    ),
    beforeRevision: revision,
    afterRevision: revision,
    createdAt,
  });
  manifest.checkpoints.push({
    checkpointId:
      `${input.journalId}:state:${input.transactionId}`,
    kind: 'BARRIER',
    revision,
    createdAt,
    transactionId: input.transactionId,
    statePayload,
  });
  manifest.activeRevisionId = input.revisionId;
  manifest.activeTransactionId =
    input.transactionId;
  manifest.updatedAt = createdAt;

  assertHistoryJournalManifest(manifest);

  return {
    store,
    manifest,
    previousManifest: forkHistoryJournalManifest(current),
    ...(recoveredRead?{recoveredRead:true}:{}),
  };
}
