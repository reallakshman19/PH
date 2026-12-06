import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IndexedDbHistoryJournalStore } from '@/adapters/history-journal/IndexedDbHistoryJournalStore';
import { PRIMARY_HISTORY_JOURNAL_STORE_ID } from '@/adapters/history-journal/browserHistoryJournalStore';
import { listRegisteredHistoryJournalStores } from '@/core/document-history/journal/registry';
import { listNativeClipboardReachability } from './nativeClipboardGc';

vi.mock('@/core/annotations/persistence', () => ({ listAnnotationNativeResourceIds: vi.fn(async () => ['sidecar']) }));
vi.mock('@/core/document/annotationRecoveryDraft', () => ({ listAnnotationRecoveryNativeResourceIds: vi.fn(async () => ['recovery']) }));

describe('native clipboard reachability journal ownership', () => {
  beforeEach(() => vi.stubGlobal('indexedDB', {}));
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('scans the registered canonical journal once without closing it', async () => {
    const canonical = new IndexedDbHistoryJournalStore({ id: PRIMARY_HISTORY_JOURNAL_STORE_ID });
    const opened = vi.spyOn(IndexedDbHistoryJournalStore.prototype, 'listAll').mockResolvedValue([]);
    const archive = vi.spyOn(IndexedDbHistoryJournalStore.prototype, 'listRecoveryReferences').mockResolvedValue([]);
    const close = vi.spyOn(IndexedDbHistoryJournalStore.prototype, 'close').mockResolvedValue();
    const registry = await import('@/core/document-history/journal/registry');
    vi.spyOn(registry, 'listRegisteredHistoryJournalStores').mockReturnValue([canonical]);

    expect(await listNativeClipboardReachability()).toEqual(new Set(['sidecar', 'recovery']));
    expect(listRegisteredHistoryJournalStores()).toEqual([canonical]);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(archive).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it('always releases a separate durable scan even if inventory fails', async () => {
    const live = new IndexedDbHistoryJournalStore({ id: PRIMARY_HISTORY_JOURNAL_STORE_ID, dbName: 'another-db' });
    const opened = vi.spyOn(IndexedDbHistoryJournalStore.prototype, 'listAll')
      .mockImplementation(async function (this: IndexedDbHistoryJournalStore) {
        if (this === live) return [];
        throw new Error('canonical inventory unavailable');
      });
    vi.spyOn(IndexedDbHistoryJournalStore.prototype, 'listRecoveryReferences').mockResolvedValue([]);
    const close = vi.spyOn(IndexedDbHistoryJournalStore.prototype, 'close').mockResolvedValue();
    const registry = await import('@/core/document-history/journal/registry');
    vi.spyOn(registry, 'listRegisteredHistoryJournalStores').mockReturnValue([live]);

    await expect(listNativeClipboardReachability()).rejects.toThrow('canonical inventory unavailable');
    expect(opened).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
    expect(close.mock.contexts[0]).not.toBe(live);
  });
});
