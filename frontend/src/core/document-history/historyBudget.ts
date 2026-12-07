import { HISTORY_POLICY } from './historyPolicy';
import type {
  HistoryState,
  HistoryTrimReason,
  Transaction,
} from './types';

export interface HistoryRetentionPolicy {
  maxUndoDepth: number;
  maxRetainedBytes: number;
  minimumRetainedTransactions: number;
}

export interface HistoryRetentionResult {
  transactions: Transaction[];
  retainedBytes: number;
  droppedTransactions: number;
  reason: HistoryTrimReason;
  overBudget: boolean;
}

const engineeringCost=new WeakMap<object,number>();
function modelCost(model:NonNullable<HistoryState['engineering']>):number{
  const cached=engineeringCost.get(model);if(cached!==undefined)return cached;
  const seen=new WeakSet<object>(),pending:unknown[]=[model];let bytes=0;
  while(pending.length){const item=pending.pop();if(typeof item==='string'){bytes+=item.length*2;continue;}if(!item||typeof item!=='object'){bytes+=8;continue;}if(seen.has(item))continue;seen.add(item);bytes+=64;for(const [key,value] of Object.entries(item)){bytes+=key.length*2+8;pending.push(value);}}
  engineeringCost.set(model,bytes);return bytes;
}
function addedBytesForState(
  state: HistoryState,
  seenSnapshots: ReadonlySet<object>,
): number {
  const bytes = state.bytes;
  const engineering=state.engineering;
  return (bytes&&!seenSnapshots.has(bytes)?bytes.byteLength:0)+(engineering&&!seenSnapshots.has(engineering)?modelCost(engineering):0);
}

function addedBytesForTransaction(
  transaction: Transaction,
  seenSnapshots: ReadonlySet<object>,
): number {
  const beforeBytes = transaction.before.bytes;
  const afterBytes = transaction.after.bytes;
  let addedBytes = addedBytesForState(
    transaction.before,
    seenSnapshots,
  );

  if (
    afterBytes
    && afterBytes !== beforeBytes
    && !seenSnapshots.has(afterBytes)
  ) {
    addedBytes += afterBytes.byteLength;
  }

  const engineering=transaction.after.engineering;
  if(engineering&&engineering!==transaction.before.engineering&&!seenSnapshots.has(engineering))addedBytes+=modelCost(engineering);
  return addedBytes;
}

function rememberTransactionSnapshots(
  transaction: Transaction,
  seenSnapshots: Set<object>,
): void {
  if(transaction.before.engineering)seenSnapshots.add(transaction.before.engineering);
  if(transaction.after.engineering)seenSnapshots.add(transaction.after.engineering);
  if (transaction.before.bytes) {
    seenSnapshots.add(transaction.before.bytes);
  }
  if (transaction.after.bytes) {
    seenSnapshots.add(transaction.after.bytes);
  }
}

export function retainedBytesForTransactions(
  transactions: readonly Transaction[],
): number {
  const seenSnapshots = new Set<object>();
  let retainedBytes = 0;

  for (const transaction of transactions) {
    retainedBytes += addedBytesForTransaction(transaction, seenSnapshots);
    rememberTransactionSnapshots(transaction, seenSnapshots);
  }

  return retainedBytes;
}

export function retainHistorySuffix(
  transactions: readonly Transaction[],
  policy: HistoryRetentionPolicy = HISTORY_POLICY,
): HistoryRetentionResult {
  const retainedNewestFirst: Transaction[] = [];
  const seenSnapshots = new Set<object>();
  let retainedBytes = 0;
  let droppedByDepth = false;
  let droppedByBytes = false;

  for (let index = transactions.length - 1; index >= 0; index -= 1) {
    if (retainedNewestFirst.length >= policy.maxUndoDepth) {
      droppedByDepth = true;
      break;
    }

    const transaction = transactions[index];
    const addedBytes = addedBytesForTransaction(transaction, seenSnapshots);
    const mustRetain = retainedNewestFirst.length < policy.minimumRetainedTransactions;

    if (!mustRetain && retainedBytes + addedBytes > policy.maxRetainedBytes) {
      droppedByBytes = true;
      break;
    }

    retainedNewestFirst.push(transaction);
    retainedBytes += addedBytes;
    rememberTransactionSnapshots(transaction, seenSnapshots);
  }

  const retained = retainedNewestFirst.reverse();
  const droppedTransactions = transactions.length - retained.length;
  const reason: HistoryTrimReason = droppedByDepth && droppedByBytes
    ? 'depth-and-bytes'
    : droppedByDepth
      ? 'depth'
      : droppedByBytes
        ? 'bytes'
        : 'none';

  return {
    transactions: retained,
    retainedBytes,
    droppedTransactions,
    reason,
    overBudget: retainedBytes > policy.maxRetainedBytes,
  };
}
