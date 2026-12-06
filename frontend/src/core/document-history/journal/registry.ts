import {withNativeResourceOperation,hasNativeResourceReferences,setNativeResourceReferenceScope} from '@/core/pdf-annotations/nativeClipboardSource';
import type {
  HistoryJournalStore,
} from './store';

import { assertHistoryJournalManifest, cloneHistoryJournalManifest, type HistoryJournalManifest } from './types';

const stores = new Map<string, HistoryJournalStore>();
export class HistoryPublicationConflict extends Error {
  constructor(){super('History changed elsewhere; the competing version was not overwritten.');this.name='HistoryPublicationConflict';}
}
const equalManifest=(a:HistoryJournalManifest|null,b:HistoryJournalManifest|null)=>JSON.stringify(a)===JSON.stringify(b);

/** Use the existing adapter's atomic compare-and-save on every production
 * publication. Legacy host adapters without CAS retain their original
 * single-owner contract, with a comparison before writing. */
async function compareAndSave(store:HistoryJournalStore,expected:HistoryJournalManifest|null,next:HistoryJournalManifest):Promise<boolean>{
  if(expected && expected.journalId!==next.journalId)throw new Error('History publication identity changed.');
  if(store.saveIfCurrent)return store.saveIfCurrent(expected,next);
  if(!equalManifest(await store.load(next.journalId),expected))return false;
  await store.save(next);
  return true;
}
export async function publishHistoryJournalManifest(store:HistoryJournalStore,expected:HistoryJournalManifest|null,next:HistoryJournalManifest):Promise<void>{
  const work=async()=>{if(!await compareAndSave(store,expected,next))throw new HistoryPublicationConflict();
    rememberConfirmedHistoryManifest(store,next);};
  if(manifestHasNativeResources(next)||expected&&manifestHasNativeResources(expected))await withNativeResourceOperation(work);else await work();
}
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
type Pending = { baseline: HistoryJournalManifest; latest: HistoryJournalManifest; initialAdmission?:boolean };
const overlays = new Map<string, { store: HistoryJournalStore; pending: Map<string, Pending> }>();

function manifestHasNativeResources(manifest:HistoryJournalManifest):boolean{
  return manifest.checkpoints.some(checkpoint=>checkpoint.statePayload&&hasNativeResourceReferences(checkpoint.statePayload.annotations));
}
function refreshOverlayScope(storeId:string){
  const pending=overlays.get(storeId)?.pending;
  setNativeResourceReferenceScope('journal:'+storeId,Boolean(pending&&[...pending.values()].some(draft=>manifestHasNativeResources(draft.baseline)||manifestHasNativeResources(draft.latest))));
}
function overlayFor(primary: HistoryJournalStore) {
  const existing = overlays.get(primary.id);
  if (existing) return existing;
  const pending = new Map<string, Pending>();
  const store: HistoryJournalStore = {
    id: primary.id, capabilities: primary.capabilities,
    ...(primary.listRecoveryDrafts?{listRecoveryDrafts:(id:string)=>primary.listRecoveryDrafts!(id)}:{}),
    async listRecoveryReferences(){
      const durable=await primary.listRecoveryReferences?.()??[];
      return [...durable,...[...pending.values()].flatMap(d=>[cloneHistoryJournalManifest(d.baseline),cloneHistoryJournalManifest(d.latest)])];
    },
    async load(id) {
      const draft = pending.get(id);
      return draft ? cloneHistoryJournalManifest(draft.latest) : primary.load(id);
    },
    async save(manifest) {
      const draft = pending.get(manifest.journalId);
      if(draft){
        if(!await store.saveIfCurrent!(draft.latest,manifest))throw new HistoryPublicationConflict();
      }else{
        await primary.save(manifest);
        rememberConfirmedHistoryManifest(primary,manifest);
      }
    },
    async saveIfCurrent(expected,manifest){
      const id=manifest.journalId;
      const draft=pending.get(id);
      if(!draft){
        const saved=await compareAndSave(primary,expected,manifest);
        if(saved)rememberConfirmedHistoryManifest(primary,manifest);
        return saved;
      }
      if(!equalManifest(expected,draft.latest))return false;
      const current=await primary.load(id);
      if(pending.get(id)!==draft)return false;
      if(!(draft.initialAdmission&&!current)
        &&!equalManifest(current,draft.baseline)&&!equalManifest(current,draft.latest))return false;
      if(!await compareAndSave(primary,current,manifest))return false;
      rememberConfirmedHistoryManifest(primary,manifest);
      if(pending.get(id)===draft)pending.delete(id);
      refreshOverlayScope(primary.id);
      return true;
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
    ...(old?.initialAdmission?{initialAdmission:true}:{}),
  });
  refreshOverlayScope(primary.id);
}

/** An issued admission manifest is known even if the very first primary
 * write fails. This is not a substitute for a missing existing journal. */
export function retainInitialHistoryManifest(store:HistoryJournalStore,manifest:HistoryJournalManifest):void{
  const primary=stores.get(store.id);
  if(!primary||(store!==primary&&store!==overlays.get(store.id)?.store))throw new Error('History store changed during admission.');
  assertHistoryJournalManifest(manifest);
  if(manifest.entries.length||manifest.activeTransactionId!==null||manifest.originalRevisionId!==manifest.activeRevisionId)
    throw new Error('Initial history recovery requires an issued admission manifest.');
  const entry=overlayFor(primary);
  if(entry.pending.has(manifest.journalId))throw new Error('Initial recovery journal already exists.');
  entry.pending.set(manifest.journalId,{baseline:cloneHistoryJournalManifest(manifest),latest:cloneHistoryJournalManifest(manifest),initialAdmission:true});
}

/** Persist the exact in-session recovery chain through the existing journal adapter.
 * Never accept external recovery records as runtime mutation authority here. */
export async function persistVolatileHistoryManifest(storeId: string, journalId: string): Promise<boolean> {
  const primary = stores.get(storeId);
  const draft = overlays.get(storeId)?.pending.get(journalId);
  if (!primary?.retainRecoveryDraft || !draft) return false;
  try {
    await primary.retainRecoveryDraft(cloneHistoryJournalManifest(draft.baseline), cloneHistoryJournalManifest(draft.latest),{initialAdmission:draft.initialAdmission});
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

/** Local registered adapters and volatile overlays contribute additional
 * roots beyond the canonical browser database. */
export function listRegisteredHistoryJournalStores():HistoryJournalStore[]{
  return [...stores.keys()].flatMap(id=>{const store=resolveHistoryJournalStore(id);return store?[store]:[];});
}

export function releaseHistoryJournalStore(
  storeId: string | null | undefined,
): void {
  if (!storeId) return;
  const primary=stores.get(storeId);
  if(primary)confirmed.delete(primary);
  overlays.delete(storeId);
  refreshOverlayScope(storeId);
  stores.delete(storeId);
}

export function clearHistoryJournalStoreRegistryForTests(): void {
  for(const id of overlays.keys())setNativeResourceReferenceScope('journal:'+id,false);
  overlays.clear();
  stores.clear();
  confirmed=new WeakMap();
}
