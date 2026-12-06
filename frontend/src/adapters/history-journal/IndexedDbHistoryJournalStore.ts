import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
} from 'idb';

import type {
  HistoryJournalStore,
} from '@/core/document-history/journal/store';
import {
  assertHistoryJournalManifest,
  cloneHistoryJournalManifest,
  type HistoryJournalManifest,
} from '@/core/document-history/journal/types';

import { createOpfsHistoryRecoveryStorage, equalManifest, validateHistoryRecoveryDraft, type HistoryRecoveryDraftStorage } from './historyRecoveryDraft';
import { warn } from '@/core/logger/service';

interface HistoryJournalDb extends DBSchema {
  manifests: {
    key: string;
    value: HistoryJournalManifest;
    indexes: {
      'by-originalRevisionId': string;
    };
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

  async save(
    manifest: HistoryJournalManifest,
  ): Promise<void> {
    assertHistoryJournalManifest(manifest);
    const db = await this.db();
    await db.put(
      'manifests',
      cloneHistoryJournalManifest(manifest),
    );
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
    assertHistoryJournalManifest(next);
    const db=await this.db();
    const tx=db.transaction('manifests','readwrite');
    const current=await tx.store.get(next.journalId)??null;
    const matches=equalManifest(current,expected);
    if(matches)await tx.store.put(cloneHistoryJournalManifest(next));
    await tx.done;
    return matches;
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
      const db = await this.db();
      const tx = db.transaction('manifests','readwrite');
      const current = await tx.store.get(manifest.journalId);
      if (!current || (!equalManifest(current,draft.baseline) && !equalManifest(current,draft.latest))) {
        await tx.done;
        warn('history','History changed during recovery; both versions retained',{journalId:manifest.journalId});
        if(strict||!current)throw new Error('History changed during recovery; both versions retained.');
        return cloneHistoryJournalManifest(current);
      }
      if (!equalManifest(current,draft.latest)) await tx.store.put(cloneHistoryJournalManifest(draft.latest));
      await tx.done;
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
    const db = await this.db();
    const manifest = await db.get(
      'manifests',
      journalId,
    );
    if(manifest)return cloneHistoryJournalManifest(await this.reconcile(manifest));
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
      const current=await db.get('manifests',journalId);
      return current?cloneHistoryJournalManifest(await this.reconcile(current)):null;
    }catch(cause){
      warn('history','Initial history recovery unavailable',{journalId,reason:String(cause)});
      return null;
    }
  }

  async listByOriginalRevision(
    originalRevisionId: string,
  ): Promise<HistoryJournalManifest[]> {
    const db = await this.db();
    const manifests = await db.getAllFromIndex(
      'manifests',
      'by-originalRevisionId',
      originalRevisionId,
    );
    return Promise.all(manifests.map(async manifest => cloneHistoryJournalManifest(await this.reconcile(manifest))));
  }

  async listAll(): Promise<HistoryJournalManifest[]> {
    const db = await this.db();
    const manifests =
      await db.getAll('manifests');
    const reconciled = await Promise.all(manifests.map(manifest=>this.reconcile(manifest,true)));
    return reconciled.sort((left,right)=>left.journalId.localeCompare(right.journalId)).map(cloneHistoryJournalManifest);
  }

  async remove(journalId: string): Promise<void> {
    const db = await this.db();
    // Never remove backing for a disputed or still-unpersisted draft.
    const archived=await this.recovery.list?.(journalId);
    if (await this.recovery.read(journalId)||archived?.records.length||archived?.warnings.length) throw new Error('Retain unresolved history recovery before removing the journal.');
    await db.delete('manifests', journalId);
  }

  private db(): Promise<IDBPDatabase<HistoryJournalDb>> {
    if (!this.dbPromise) {
      this.dbPromise = openDB<HistoryJournalDb>(
        this.dbName,
        1,
        {
          upgrade(db) {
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
          },
        },
      );
    }
    return this.dbPromise;
  }
}
