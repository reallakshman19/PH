import type {
  HistoryJournalStore,
} from './store';

import { assertHistoryJournalManifest, cloneHistoryJournalManifest, type HistoryJournalManifest } from './types';

const stores = new Map<string, HistoryJournalStore>();
// Last successfully read or published state-transaction baseline, scoped to
// the registered adapter instance. Never synthesize a missing journal.
let confirmed = new WeakMap<HistoryJournalStore,Map<string,HistoryJournalManifest>>();

export function rememberConfirmedHistoryManifest(store:HistoryJournalStore,manifest:HistoryJournalManifest):void{
  assertHistoryJournalManifest(manifest);
  const primary=stores.get(store.id);
  if(!primary||(store!==primary&&store!==overlays.get(store.id)?.store))return;
  let entries=confirmed.get(primary);
  if(!entries){entries=new Map();confirmed.set(primary,entries);}
  entries.set(manifest.journalId,cloneHistoryJournalManifest(manifest));
}

export function lastConfirmedHistoryManifest(store:HistoryJournalStore,journalId:string):HistoryJournalManifest|null{
  const primary=stores.get(store.id);
  if(!primary||(store!==primary&&store!==overlays.get(store.id)?.store))return null;
  const manifest=confirmed.get(primary)?.get(journalId);
  return manifest?cloneHistoryJournalManifest(manifest):null;
}
// Only prepared, issued runtime transactions can enter this overlay. It is
// never populated from recovery files or treated as durable storage.
type Pending = { baseline: HistoryJournalManifest; latest: HistoryJournalManifest };
const overlays = new Map<string, { store: HistoryJournalStore; pending: Map<string, Pending> }>();

function overlayFor(primary: HistoryJournalStore) {
  const existing = overlays.get(primary.id);
  if (existing) return existing;
  const pending = new Map<string, Pending>();
  const store: HistoryJournalStore = {
    id: primary.id, capabilities: primary.capabilities,
    ...(primary.listRecoveryDrafts?{listRecoveryDrafts:(id:string)=>primary.listRecoveryDrafts!(id)}:{}),
    async load(id) {
      const draft = pending.get(id);
      return draft ? cloneHistoryJournalManifest(draft.latest) : primary.load(id);
    },
    async save(manifest) {
      const draft = pending.get(manifest.journalId);
      if (draft) {
        const current = await primary.load(manifest.journalId);
        if (JSON.stringify(current) !== JSON.stringify(draft.baseline)
          && JSON.stringify(current) !== JSON.stringify(draft.latest)) {
          throw new Error('Durable history changed elsewhere; recovery history remains in this session.');
        }
      }
      await primary.save(manifest);
      rememberConfirmedHistoryManifest(primary,manifest);
      pending.delete(manifest.journalId);
    },
    async listByOriginalRevision(revisionId) {
      const result = await primary.listByOriginalRevision(revisionId);
      const merged = new Map(result.map(item => [item.journalId, item]));
      for (const [id, draft] of pending) if (draft.latest.originalRevisionId === revisionId) {
        merged.set(id, cloneHistoryJournalManifest(draft.latest));
      }
      return [...merged.values()];
    },
    async listAll() {
      // Never collect revision backing while an uncommitted history exists.
      if (pending.size) throw new Error('Revision cleanup deferred while history recovery is pending.');
      return primary.listAll();
    },
    async remove(id) {
      if (pending.has(id)) throw new Error('Retain unresolved history until it is persisted.');
      await primary.remove(id);
    },
  };
  const entry = { store, pending };
  overlays.set(primary.id, entry);
  return entry;
}

/** Recover a known same-revision journal write, retaining its exact baseline.
 * Not a general authorization API; callers pass their already prepared manifest. */
export function retainVolatileHistoryManifest(store: HistoryJournalStore,
  previous: HistoryJournalManifest, next: HistoryJournalManifest): void {
  const primary = stores.get(store.id);
  if (!primary || (store !== primary && store !== overlays.get(store.id)?.store)) {
    throw new Error('History store changed during recovery');
  }
  assertHistoryJournalManifest(previous);
  assertHistoryJournalManifest(next);
  if (previous.journalId !== next.journalId || previous.activeRevisionId !== next.activeRevisionId
    || previous.revisionStoreId !== next.revisionStoreId) {
    throw new Error('Recovery requires the same immutable PDF revision');
  }
  const entry = overlayFor(primary);
  const old = entry.pending.get(next.journalId);
  if (old && JSON.stringify(old.latest) !== JSON.stringify(previous)) throw new Error('Recovery history cursor changed');
  entry.pending.set(next.journalId, {
    baseline: old?.baseline ?? cloneHistoryJournalManifest(previous),
    latest: cloneHistoryJournalManifest(next),
  });
}

/** Persist the exact in-session recovery chain through the existing journal adapter.
 * Never accept external recovery records as runtime mutation authority here. */
export async function persistVolatileHistoryManifest(storeId: string, journalId: string): Promise<boolean> {
  const primary = stores.get(storeId);
  const draft = overlays.get(storeId)?.pending.get(journalId);
  if (!primary?.retainRecoveryDraft || !draft) return false;
  try {
    await primary.retainRecoveryDraft(cloneHistoryJournalManifest(draft.baseline), cloneHistoryJournalManifest(draft.latest));
    return true;
  } catch {
    return false;
  }
}

export function hasVolatileHistory(storeId: string | null, journalId: string | null): boolean {
  return Boolean(storeId && journalId && overlays.get(storeId)?.pending.has(journalId));
}

export function registerHistoryJournalStore(
  store: HistoryJournalStore,
): void {
  const existing = stores.get(store.id);
  if (existing && existing !== store) {
    throw new Error(
      `A different HistoryJournalStore is already registered for id ${store.id}.`,
    );
  }
  stores.set(store.id, store);
}

export function resolveHistoryJournalStore(
  storeId: string,
): HistoryJournalStore | null {
  return overlays.get(storeId)?.store ?? stores.get(storeId) ?? null;
}

export function releaseHistoryJournalStore(
  storeId: string | null | undefined,
): void {
  if (!storeId) return;
  const primary=stores.get(storeId);
  if(primary)confirmed.delete(primary);
  overlays.delete(storeId);
  stores.delete(storeId);
}

export function clearHistoryJournalStoreRegistryForTests(): void {
  overlays.clear();
  stores.clear();
  confirmed=new WeakMap();
}
