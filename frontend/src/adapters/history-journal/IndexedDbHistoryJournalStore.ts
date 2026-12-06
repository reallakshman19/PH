import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
} from 'idb';

import type {
  HistoryJournalStore,
} from '@/core/document-history/journal/store';
import {
  cloneHistoryJournalManifest,
  type HistoryJournalManifest,
} from '@/core/document-history/journal/types';

import { createOpfsHistoryRecoveryStorage, equalManifest, validateHistoryRecoveryDraft, type HistoryRecoveryDraftStorage } from './historyRecoveryDraft';
import { warn } from '@/core/logger/service';
import {matchesStoredHistoryManifest,planCheckpointPayloadWrites,type StoredHistoryManifest,type StoredCheckpointPayload} from './incrementalCheckpointStorage';
import {encodeHistoryManifestAsync,decodeHistoryManifestAsync} from './incrementalCheckpointStorageClient';

interface HistoryJournalDb extends DBSchema {
  manifests: {
    key: string;
    value: StoredHistoryManifest;
    indexes: {
      'by-originalRevisionId': string;
    };
  };
  checkpointPayloads:{
    key:[string,string];
    value:StoredCheckpointPayload;
    indexes:{'by-journalId':string};
  };
}

export class IndexedDbHistoryJournalStore
implements HistoryJournalStore {
  readonly id: string;
  readonly capabilities = Object.freeze({
    persistent: true,
  });

  private readonly dbName: string;
  private readonly recovery: HistoryRecoveryDraftStorage;
  private dbPromise: Promise<
    IDBPDatabase<HistoryJournalDb>
  > | null = null;

  constructor(input: {
    id: string;
    dbName?: string;
    recoveryStorage?: HistoryRecoveryDraftStorage;
  }) {
    if (!input.id.trim()) {
      throw new Error(
        'HistoryJournalStore id must be non-empty.',
      );
    }
    this.id = input.id;
    this.recovery = input.recoveryStorage ?? createOpfsHistoryRecoveryStorage(input.id);
    this.dbName =
      input.dbName
      ?? `pdf-hub-history-journal-${input.id}`;
  }

  async probe(): Promise<void> {
    await this.db();
  }

  isCanonicalStore(storeId: string): boolean {
    return this.id === storeId && this.dbName === `pdf-hub-history-journal-${storeId}`;
  }

  /** Release an independently acquired connection without disturbing other adapters. */
  async close(): Promise<void> {
    const pending = this.dbPromise;
    this.dbPromise = null;
    if (pending) await pending.then(db => db.close(), () => undefined);
  }

  async save(
    manifest: HistoryJournalManifest,
  ): Promise<void> {
    await this.publish(manifest);
  }

  async listRecoveryReferences():Promise<HistoryJournalManifest[]>{
    const inventory=await this.recovery.listAll?.();
    if(!inventory)return [];
    // Failure to enumerate archived roots must not authorize destructive GC.
    // This does not prevent editing, saving, or independent recovery.
    if(inventory.warnings.length)throw new Error('Recovery archive inventory incomplete: '+inventory.warnings.join('; '));
    return inventory.records.flatMap(({value})=>[cloneHistoryJournalManifest(value.baseline),cloneHistoryJournalManifest(value.latest)]);
  }

  async listRecoveryDrafts(journalId:string) {
    return this.recovery.list?this.recovery.list(journalId):{records:[],warnings:[]};
  }

  async retainRecoveryDraft(baseline: HistoryJournalManifest, latest: HistoryJournalManifest,options?:{initialAdmission?:boolean}): Promise<void> {
    await this.recovery.retain({version:1,baseline,latest,...(options?.initialAdmission?{initialAdmission:true}:{})});
  }

  async saveIfCurrent(expected:HistoryJournalManifest|null,next:HistoryJournalManifest):Promise<boolean>{
    return this.publish(next,{expected});
  }

  /** All header and payload changes commit together. A legacy inline record
   * stays intact until the first successful incremental publication. */
  private async publish(next:HistoryJournalManifest,compare?:{expected:HistoryJournalManifest|null}):Promise<boolean>{
    const [split,expected]=await Promise.all([encodeHistoryManifestAsync(next),
      compare?.expected?encodeHistoryManifestAsync(compare.expected):Promise.resolve(null)]);
    const db=await this.db();
    const tx=db.transaction(['manifests','checkpointPayloads'],'readwrite');
    try{
      const headers=tx.objectStore('manifests');
      const payloadStore=tx.objectStore('checkpointPayloads');
      const [header,old]=await Promise.all([
        headers.get(next.journalId),payloadStore.index('by-journalId').getAll(next.journalId),
      ]);
      if(compare&&!matchesStoredHistoryManifest(header,old,expected)){
        await tx.done;return false;
      }
      const writes=planCheckpointPayloadWrites(old,split.payloads);
      // An unchanged checkpoint payload is not written again, even during
      // cursor navigation. Abandoned tail payloads are removed atomically.
      await Promise.all([...writes.put.map(p=>payloadStore.put(p)),...writes.remove.map(key=>payloadStore.delete(key)),headers.put(split.header)]);
      await tx.done;
      return true;
    }catch(cause){
      try{tx.abort();}catch{/* transaction already ended */}
      await tx.done.catch(()=>undefined);throw cause;
    }
  }

  private async readPrimary(journalId:string):Promise<HistoryJournalManifest|null>{
    const db=await this.db();
    const tx=db.transaction(['manifests','checkpointPayloads'],'readonly');
    const [header,payloads]=await Promise.all([
      tx.objectStore('manifests').get(journalId),tx.objectStore('checkpointPayloads').index('by-journalId').getAll(journalId),
    ]);
    await tx.done;
    return header?decodeHistoryManifestAsync(header,payloads):null;
  }

  private async readInventory(originalRevisionId?:string):Promise<HistoryJournalManifest[]>{
    const db=await this.db();
    const tx=db.transaction(['manifests','checkpointPayloads'],'readonly');
    const headers=await (originalRevisionId===undefined?tx.objectStore('manifests').getAll():
      tx.objectStore('manifests').index('by-originalRevisionId').getAll(originalRevisionId));
    const payloadStore=tx.objectStore('checkpointPayloads').index('by-journalId');
    const payloads=await Promise.all(headers.map(h=>payloadStore.getAll(h.journalId)));
    await tx.done;
    // Decode sequentially to bound concurrent worker memory for inventories.
    const manifests:HistoryJournalManifest[]=[];
    for(let index=0;index<headers.length;index++)manifests.push(await decodeHistoryManifestAsync(headers[index],payloads[index]));
    return manifests;
  }

  private async reconcile(manifest: HistoryJournalManifest, strict = false): Promise<HistoryJournalManifest> {
    try {
      const draft = await this.recovery.read(manifest.journalId);
      if (!draft) return manifest;
      validateHistoryRecoveryDraft(draft,manifest.journalId);
      if (!equalManifest(manifest,draft.baseline) && !equalManifest(manifest,draft.latest)) {
        throw new Error('History changed since recovery was recorded; both versions retained.');
      }
      // Compare again in the same IndexedDB write transaction, so a concurrent
      // tab cannot be overwritten between the comparison and the write.
      const current=await this.readPrimary(manifest.journalId);
      if(!current||(!equalManifest(current,draft.baseline)&&!equalManifest(current,draft.latest))
        ||(!equalManifest(current,draft.latest)&&!await this.saveIfCurrent(current,draft.latest))){
        warn('history','History changed during recovery; both versions retained',{journalId:manifest.journalId});
        if(strict)throw new Error('History changed during recovery; both versions retained.');
        return await this.readPrimary(manifest.journalId)??manifest;
      }
      // Failure to clean the fallback cannot invalidate committed recovery.
      await this.recovery.clearIfCurrent(draft).catch(() => undefined);
      return cloneHistoryJournalManifest(draft.latest);
    } catch (cause) {
      warn('history','Independent history recovery remains unresolved',{journalId:manifest.journalId,reason:String(cause)});
      if (strict) throw cause;
      return manifest;
    }
  }

  async load(
    journalId: string,
  ): Promise<HistoryJournalManifest | null> {
    const manifest=await this.readPrimary(journalId);
    if(manifest)return this.reconcile(manifest);
    // A missing pre-existing journal is not an empty journal. Only an
    // independently recorded first admission may create a new primary.
    try{
      const draft=await this.recovery.read(journalId);
      if(!draft?.initialAdmission)return null;
      validateHistoryRecoveryDraft(draft,journalId);
      if(await this.saveIfCurrent(null,draft.latest)){
        await this.recovery.clearIfCurrent(draft).catch(()=>undefined);
        return cloneHistoryJournalManifest(draft.latest);
      }
      const current=await this.readPrimary(journalId);
      return current?this.reconcile(current):null;
    }catch(cause){
      warn('history','Initial history recovery unavailable',{journalId,reason:String(cause)});
      return null;
    }
  }

  async listByOriginalRevision(
    originalRevisionId: string,
  ): Promise<HistoryJournalManifest[]> {
    const manifests=await this.readInventory(originalRevisionId);
    return Promise.all(manifests.map(manifest=>this.reconcile(manifest)));
  }

  async listAll(): Promise<HistoryJournalManifest[]> {
    const manifests=await this.readInventory();
    const reconciled = await Promise.all(manifests.map(manifest=>this.reconcile(manifest,true)));
    return reconciled.sort((left,right)=>left.journalId.localeCompare(right.journalId));
  }

  async remove(journalId: string): Promise<void> {
    const db = await this.db();
    // Never remove backing for a disputed or still-unpersisted draft.
    const archived=await this.recovery.list?.(journalId);
    if (await this.recovery.read(journalId)||archived?.records.length||archived?.warnings.length) throw new Error('Retain unresolved history recovery before removing the journal.');
    const tx=db.transaction(['manifests','checkpointPayloads'],'readwrite');
    const payloadStore=tx.objectStore('checkpointPayloads');
    const keys=await payloadStore.index('by-journalId').getAllKeys(journalId);
    await Promise.all([...keys.map(key=>payloadStore.delete(key)),tx.objectStore('manifests').delete(journalId)]);
    await tx.done;
  }

  private db(): Promise<IDBPDatabase<HistoryJournalDb>> {
    if (!this.dbPromise) {
      this.dbPromise = openDB<HistoryJournalDb>(
        this.dbName,
        2,
        {
          upgrade(db,oldVersion) {
            if(oldVersion<1){
            const store = db.createObjectStore(
              'manifests',
              {
                keyPath: 'journalId',
              },
            );
            store.createIndex(
              'by-originalRevisionId',
              'originalRevisionId',
              { unique: false },
            );
            }
            if(oldVersion<2){
              const payloads=db.createObjectStore('checkpointPayloads',{keyPath:['journalId','checkpointId']});
              payloads.createIndex('by-journalId','journalId',{unique:false});
            }
          },
          blocking:()=>{void this.dbPromise?.then(db=>{db.close();this.dbPromise=null;});},
        },
      );
    }
    return this.dbPromise;
  }
}
