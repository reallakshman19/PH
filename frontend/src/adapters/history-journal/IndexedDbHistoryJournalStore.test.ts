import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialHistoryJournalManifest, type HistoryJournalManifest } from '@/core/document-history/journal/types';
import { IndexedDbHistoryJournalStore } from './IndexedDbHistoryJournalStore';
import type { PendingHistoryDraft, HistoryRecoveryDraftStorage } from './historyRecoveryDraft';

import type {StoredHistoryManifest,StoredCheckpointPayload} from './incrementalCheckpointStorage';
const manifestsStore = new Map<string, StoredHistoryManifest>();
const payloadStore = new Map<string,StoredCheckpointPayload>();
let payloadWrites=0;
const closeConnection=vi.fn();
const payloadKey=(journalId:string,checkpointId:string)=>JSON.stringify([journalId,checkpointId]);

vi.mock('idb',()=>({
  openDB:vi.fn(async (_name:string,_version:number,opts?:{upgrade?:(db:unknown,oldVersion:number)=>void})=>{
    opts?.upgrade?.({createObjectStore:vi.fn(()=>({createIndex:vi.fn()}))},0);
    const manifests={
      get:async(id:string)=>structuredClone(manifestsStore.get(id)),
      getAll:async()=>structuredClone([...manifestsStore.values()]),
      put:async(value:StoredHistoryManifest)=>{manifestsStore.set(value.journalId,structuredClone(value));},
      delete:async(id:string)=>{manifestsStore.delete(id);},
      index:()=>({getAll:async(revisionId:string)=>structuredClone([...manifestsStore.values()].filter(m=>m.originalRevisionId===revisionId))}),
    };
    const payloads={
      put:async(value:StoredCheckpointPayload)=>{payloadWrites++;payloadStore.set(payloadKey(value.journalId,value.checkpointId),structuredClone(value));},
      delete:async(key:[string,string])=>{payloadStore.delete(payloadKey(...key));},
      index:()=>({
        getAll:async(id:string)=>structuredClone([...payloadStore.values()].filter(p=>p.journalId===id)),
        getAllKeys:async(id:string)=>[...payloadStore.values()].filter(p=>p.journalId===id).map(p=>[p.journalId,p.checkpointId]),
      }),
    };
    return {close:closeConnection,transaction:()=>({objectStore:(name:string)=>name==='manifests'?manifests:payloads,done:Promise.resolve(),abort:()=>undefined})};
  }),
}));

describe('IndexedDbHistoryJournalStore', () => {
  beforeEach(() => {
    manifestsStore.clear();payloadStore.clear();payloadWrites=0;closeConnection.mockClear();
  });

  it('closes an owned connection once and supports a later reopen', async () => {
    const store = new IndexedDbHistoryJournalStore({id:'owned'});
    expect(store.isCanonicalStore('owned')).toBe(true);
    expect(new IndexedDbHistoryJournalStore({id:'owned',dbName:'custom'}).isCanonicalStore('owned')).toBe(false);
    await store.probe();
    await store.close();
    await store.close();
    expect(closeConnection).toHaveBeenCalledTimes(1);
    await store.probe();
    await store.close();
    expect(closeConnection).toHaveBeenCalledTimes(2);
  });

  it('migrates inline checkpoints, writes only changed payloads and removes abandoned checkpoint records',async()=>{
    const store=new IndexedDbHistoryJournalStore({id:'incremental'});
    const baseline=createInitialHistoryJournalManifest({journalId:'split',revisionStoreId:'revs',revisionId:'sha256:rev1',fileName:'doc.pdf'});
    const checkpoint={checkpointId:'split:periodic',kind:'PERIODIC' as const,revision:{storeId:'revs',revisionId:'sha256:rev1'},
      createdAt:baseline.createdAt,statePayload:{schemaVersion:1 as const,annotations:[],writer:{elements:[],selectedIds:[],activeId:null}}};
    const legacy:HistoryJournalManifest={...baseline,checkpoints:[...baseline.checkpoints,checkpoint]};
    manifestsStore.set('split',structuredClone(legacy));
    expect(await store.load('split')).toEqual(legacy);
    await store.save(legacy);
    expect(payloadWrites).toBe(1);
    expect(payloadStore.get(payloadKey('split','split:periodic'))?.payloadJson).toBe(JSON.stringify(checkpoint.statePayload));
    expect(manifestsStore.get('split')?.checkpoints[1].statePayload).toBeUndefined();
    expect(await store.load('split')).toEqual(legacy);
    const cursor={...legacy,updatedAt:'2026-12-06T12:00:00Z'};
    expect(await store.saveIfCurrent(legacy,cursor)).toBe(true);
    expect(payloadWrites).toBe(1);
    expect(await store.saveIfCurrent(legacy,baseline)).toBe(false);
    expect(await store.load('split')).toEqual(cursor);
    await store.save(baseline);
    expect(payloadStore.size).toBe(0);
    expect(await store.load('split')).toEqual(baseline);
  });

  it('recovers an issued initial admission when the first primary write never committed',async()=>{
    let draft:PendingHistoryDraft|null=null;
    const recovery:HistoryRecoveryDraftStorage={read:async()=>draft,retain:async value=>{draft=value;},clearIfCurrent:async()=>{draft=null;}};
    const baseline=createInitialHistoryJournalManifest({journalId:'initial',revisionStoreId:'revs',revisionId:'sha256:rev1',fileName:'doc.pdf'});
    const latest={...baseline,updatedAt:'2026-12-06T00:00:00Z'};
    const first=new IndexedDbHistoryJournalStore({id:'initial-test',recoveryStorage:recovery});
    await first.retainRecoveryDraft(baseline,latest);
    expect(await first.load('initial')).toBeNull();
    await first.retainRecoveryDraft(baseline,latest,{initialAdmission:true});
    const reopened=new IndexedDbHistoryJournalStore({id:'initial-test',recoveryStorage:recovery});
    expect(await reopened.load('initial')).toEqual(latest);
    expect(draft).toBeNull();
    expect(await reopened.saveIfCurrent(null,baseline)).toBe(false);
    expect(await reopened.load('initial')).toEqual(latest);
  });

  it('reconciles a retained draft through a fresh adapter without replacing a divergent primary', async () => {
    let draft: PendingHistoryDraft | null = null;
    const recovery: HistoryRecoveryDraftStorage = {
      read: async () => draft,
      retain: async value => { draft = value; },
      clearIfCurrent: async () => { draft = null; },
    };
    const baseline = createInitialHistoryJournalManifest({journalId:'recover',revisionStoreId:'revs',revisionId:'sha256:rev1',fileName:'doc.pdf',createdAt:'2026-01-01T00:00:00Z'});
    const latest = {...baseline,updatedAt:'2026-01-01T00:01:00Z'};
    const first = new IndexedDbHistoryJournalStore({id:'test',recoveryStorage:recovery});
    await first.save(baseline);
    await first.retainRecoveryDraft(baseline,latest);
    const reopened = new IndexedDbHistoryJournalStore({id:'test',recoveryStorage:recovery});
    expect(await reopened.load('recover')).toEqual(latest);
    expect(draft).toBeNull();
    await first.retainRecoveryDraft(baseline,{...latest,updatedAt:'2026-01-01T00:02:00Z'});
    expect(await reopened.load('recover')).toEqual(latest);
    expect(draft).not.toBeNull();
    await expect(reopened.listAll()).rejects.toThrow('History changed');
    await expect(reopened.remove('recover')).rejects.toThrow('Retain unresolved history');
  });

  it('rejects empty ids and probes, saves, loads, lists, and removes cloned manifests', async () => {
    expect(() => new IndexedDbHistoryJournalStore({ id: '   ' })).toThrow('non-empty');

    const store = new IndexedDbHistoryJournalStore({ id: 'test-journal' });
    await store.probe();

    const m1 = createInitialHistoryJournalManifest({
      journalId: 'j-b',
      revisionStoreId: 'revs',
      revisionId: 'sha256:rev1',
      fileName: 'doc1.pdf',
    });
    const m2 = createInitialHistoryJournalManifest({
      journalId: 'j-a',
      revisionStoreId: 'revs',
      revisionId: 'sha256:rev2',
      fileName: 'doc2.pdf',
    });

    await store.save(m1);
    await store.save(m2);

    const loaded = await store.load('j-b');
    expect(loaded?.fileName).toBe('doc1.pdf');
    expect(await store.load('missing')).toBeNull();

    await expect(store.listByOriginalRevision('sha256:rev1')).resolves.toHaveLength(1);
    const all = await store.listAll();
    expect(all.map((m) => m.journalId)).toEqual(['j-a', 'j-b']);

    await store.remove('j-a');
    await expect(store.listAll()).resolves.toHaveLength(1);
  });
});
