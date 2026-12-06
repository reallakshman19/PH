import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialHistoryJournalManifest, type HistoryJournalManifest } from '@/core/document-history/journal/types';
import { IndexedDbHistoryJournalStore } from './IndexedDbHistoryJournalStore';
import type { PendingHistoryDraft, HistoryRecoveryDraftStorage } from './historyRecoveryDraft';

const manifestsStore = new Map<string, HistoryJournalManifest>();

vi.mock('idb', () => ({
  openDB: vi.fn(async (_dbName: string, _version: number, opts?: { upgrade?: (db: unknown) => void }) => {
    const createIndex = vi.fn();
    opts?.upgrade?.({
      createObjectStore: vi.fn(() => ({ createIndex })),
    });
    return {
      put: vi.fn(async (_storeName: string, value: HistoryJournalManifest) => {
        manifestsStore.set(value.journalId, value);
      }),
      get: vi.fn(async (_storeName: string, journalId: string) => manifestsStore.get(journalId)),
      getAllFromIndex: vi.fn(async (_storeName: string, _indexName: string, originalRevisionId: string) =>
        [...manifestsStore.values()].filter((item) => item.originalRevisionId === originalRevisionId)),
      getAll: vi.fn(async () => [...manifestsStore.values()]),
      transaction: vi.fn(() => ({
        store: {
          get: async (id: string) => manifestsStore.get(id),
          put: async (value: HistoryJournalManifest) => { manifestsStore.set(value.journalId,value); },
        },
        done: Promise.resolve(),
      })),
      delete: vi.fn(async (_storeName: string, journalId: string) => {
        manifestsStore.delete(journalId);
      }),
    };
  }),
}));

describe('IndexedDbHistoryJournalStore', () => {
  beforeEach(() => {
    manifestsStore.clear();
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
