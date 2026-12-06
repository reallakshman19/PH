import { assertHistoryJournalManifest, cloneHistoryJournalManifest, type HistoryJournalManifest } from '@/core/document-history/journal/types';

import { readLocalRecoveryInventory, type LocalRecoveryInventory } from '@/core/document/localRecoveryInventory';

export interface PendingHistoryDraft {
  version: 1;
  /** Only issued empty admission baselines can recover into an absent primary. */
  initialAdmission?:boolean;
  baseline: HistoryJournalManifest;
  latest: HistoryJournalManifest;
}

export interface HistoryRecoveryDraftStorage {
  read(journalId: string): Promise<PendingHistoryDraft | null>;
  retain(draft: PendingHistoryDraft): Promise<void>;
  clearIfCurrent(draft: PendingHistoryDraft): Promise<void>;
  list?(journalId:string):Promise<LocalRecoveryInventory<PendingHistoryDraft>>;
  listAll?():Promise<LocalRecoveryInventory<PendingHistoryDraft>>;
}

export function equalManifest(a: HistoryJournalManifest | null, b: HistoryJournalManifest | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function validateHistoryRecoveryDraft(draft: PendingHistoryDraft, journalId: string): void {
  if (draft.version !== 1) throw new Error('Unsupported history recovery draft.');
  assertHistoryJournalManifest(draft.baseline);
  assertHistoryJournalManifest(draft.latest);
  if(draft.initialAdmission&&(draft.baseline.entries.length!==0||draft.baseline.activeTransactionId!==null
    ||draft.baseline.originalRevisionId!==draft.baseline.activeRevisionId))throw new Error('Invalid initial recovery baseline.');
  for (const manifest of [draft.baseline, draft.latest]) {
    if (manifest.journalId !== journalId || manifest.revisionStoreId !== draft.baseline.revisionStoreId
      || manifest.originalRevisionId !== draft.baseline.originalRevisionId
      || manifest.activeRevisionId !== draft.baseline.activeRevisionId) {
      throw new Error('History recovery draft belongs to a different revision or journal.');
    }
  }
}

/** Independent local fallback; not a new history engine. Only reconcile an
 * exact baseline (or a previously committed latest manifest). */
export function createOpfsHistoryRecoveryStorage(storeId: string): HistoryRecoveryDraftStorage {
  const folderName = 'docplane-history-recovery';
  const prefix=encodeURIComponent(storeId)+'-';
  const name = (id: string) => prefix + encodeURIComponent(id) + '.json';
  const queues = new Map<string, Promise<unknown>>();
  async function serialized<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(id) ?? Promise.resolve();
    const job = previous.catch(() => undefined).then(() => {
      const locks = globalThis.navigator?.locks;
      return locks ? locks.request('docplane-history-recovery:' + name(id), task) : task();
    });
    queues.set(id, job);
    try { return await job; } finally { if (queues.get(id) === job) queues.delete(id); }
  }
  async function folder(create: boolean) {
    if (!globalThis.navigator?.storage?.getDirectory) throw new Error('Independent history storage unavailable.');
    return (await navigator.storage.getDirectory()).getDirectoryHandle(folderName, {create});
  }
  async function read(id: string): Promise<PendingHistoryDraft | null> {
    if (!globalThis.navigator?.storage?.getDirectory) return null;
    try {
      const dir = await folder(false);
      const file = await (await dir.getFileHandle(name(id))).getFile();
      if(!file.size)return null;
      const draft = JSON.parse(await file.text()) as PendingHistoryDraft;
      validateHistoryRecoveryDraft(draft,id);
      return draft;
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'NotFoundError') return null;
      throw cause;
    }
  }
  async function write(dir: FileSystemDirectoryHandle, fileName: string, draft: PendingHistoryDraft) {
    const handle = await dir.getFileHandle(fileName,{create:true});
    const stream = await handle.createWritable();
    try { await stream.write(JSON.stringify(draft)); await stream.close(); }
    catch (cause) { try { await stream.abort(); } catch { /* keep prior committed bytes */ } throw cause; }
  }
  return {
    read: id => serialized(id, () => read(id)),
    listAll:async()=>{
      if(!globalThis.navigator?.storage?.getDirectory)return {records:[],warnings:[]};
      let dir:FileSystemDirectoryHandle;
      try{dir=await folder(false);}catch(cause){
        if(cause instanceof DOMException&&cause.name==='NotFoundError')return {records:[],warnings:[]};
        throw cause;
      }
      // Decode journal identity from each validated record and confirm its
      // exact filename belongs to this adapter; do not merge claims.
      return readLocalRecoveryInventory(dir,n=>n.startsWith(prefix)&&(n.endsWith('.json')||n.includes('.json.conflict-')),raw=>{
        const draft=JSON.parse(raw) as PendingHistoryDraft;
        validateHistoryRecoveryDraft(draft,draft.latest.journalId);return draft;
      }).then(inventory=>({...inventory,records:inventory.records.filter(r=>r.name===name(r.value.latest.journalId)||r.name.startsWith(name(r.value.latest.journalId)+'.conflict-'))}));
    },
    list: id=>serialized(id,async()=>{
      if(!globalThis.navigator?.storage?.getDirectory)return {records:[],warnings:[]};
      let dir:FileSystemDirectoryHandle;
      try{dir=await folder(false);}catch(cause){
        if(cause instanceof DOMException&&cause.name==='NotFoundError')return {records:[],warnings:[]};
        throw cause;
      }
      return readLocalRecoveryInventory(dir,n=>n===name(id)||n.startsWith(name(id)+'.conflict-'),raw=>{
        const draft=JSON.parse(raw) as PendingHistoryDraft;
        validateHistoryRecoveryDraft(draft,id);return draft;
      });
    }),
    retain: draft => {
      const id = draft.latest.journalId;
      validateHistoryRecoveryDraft(draft,id);
      const snapshot = { version:1 as const, baseline:cloneHistoryJournalManifest(draft.baseline), latest:cloneHistoryJournalManifest(draft.latest),...(draft.initialAdmission?{initialAdmission:true}:{}) };
      return serialized(id, async () => {
        const old = await read(id);
        const dir = await folder(true);
        const extendsPrevious = old && equalManifest(old.baseline,snapshot.baseline)
          && old.latest.entries.every((entry,index) => JSON.stringify(entry) === JSON.stringify(snapshot.latest.entries[index]))
          && old.latest.checkpoints.every(checkpoint => snapshot.latest.checkpoints.some(next => JSON.stringify(next) === JSON.stringify(checkpoint)));
        if (old && !equalManifest(old.latest,snapshot.baseline) && !equalManifest(old.latest,snapshot.latest) && !extendsPrevious) {
          // Preserve both independent claims rather than overwriting either.
          await write(dir,name(id)+'.conflict-'+crypto.randomUUID(),snapshot);
          throw new Error('Divergent history recovery draft retained separately.');
        }
        await write(dir,name(id),old ? {...snapshot,baseline:old.baseline,...(old.initialAdmission?{initialAdmission:true}:{})} : snapshot);
      });
    },
    clearIfCurrent: draft => serialized(draft.latest.journalId, async () => {
      const old = await read(draft.latest.journalId);
      if (old && equalManifest(old.baseline,draft.baseline) && equalManifest(old.latest,draft.latest)) {
        await (await folder(false)).removeEntry(name(draft.latest.journalId));
      }
    }),
  };
}
