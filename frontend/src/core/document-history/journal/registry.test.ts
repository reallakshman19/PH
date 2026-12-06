import { beforeEach, describe, expect, it } from 'vitest';

import { MemoryHistoryJournalStore } from '@/adapters/history-journal/MemoryHistoryJournalStore';
import {
  clearHistoryJournalStoreRegistryForTests,
  registerHistoryJournalStore,
  releaseHistoryJournalStore,
  resolveHistoryJournalStore,publishHistoryJournalManifest,HistoryPublicationConflict,
} from './registry';
import {createInitialHistoryJournalManifest} from './types';

describe('history journal store registry', () => {
  beforeEach(() => {
    clearHistoryJournalStoreRegistryForTests();
  });

  it('registers, resolves and releases stores by identity', () => {
    const store = new MemoryHistoryJournalStore({
      id: 'journal-registry',
    });

    registerHistoryJournalStore(store);
    expect(
      resolveHistoryJournalStore(store.id),
    ).toBe(store);

    releaseHistoryJournalStore(store.id);
    expect(
      resolveHistoryJournalStore(store.id),
    ).toBeNull();
  });

  it('accepts only one competing publication against the same cursor',async()=>{
    const store=new MemoryHistoryJournalStore({id:'competing'});
    registerHistoryJournalStore(store);
    const baseline=createInitialHistoryJournalManifest({journalId:'shared',revisionStoreId:'revisions',revisionId:'rev',fileName:'test.pdf'});
    await store.save(baseline);
    const a={...baseline,updatedAt:'2026-12-06T15:00:00Z'};
    const b={...baseline,updatedAt:'2026-12-06T15:00:01Z'};
    const results=await Promise.allSettled([publishHistoryJournalManifest(store,baseline,a),publishHistoryJournalManifest(store,baseline,b)]);
    expect(results.filter(item=>item.status==='fulfilled')).toHaveLength(1);
    const rejected=results.find(item=>item.status==='rejected');
    expect(rejected?.reason).toBeInstanceOf(HistoryPublicationConflict);
    expect(await store.load('shared')).toEqual(a);
  });

  it('rejects a different store under an existing id', () => {
    registerHistoryJournalStore(
      new MemoryHistoryJournalStore({
        id: 'journal-registry',
      }),
    );

    expect(() =>
      registerHistoryJournalStore(
        new MemoryHistoryJournalStore({
          id: 'journal-registry',
        }),
      ),
    ).toThrow(/different HistoryJournalStore/);
  });
});
