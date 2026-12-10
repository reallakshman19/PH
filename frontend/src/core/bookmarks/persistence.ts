import { openDB } from 'idb';
import type { AppBookmark } from './types';
import type { PageGraph, PageNode } from '@/core/pages/types';

const DB_NAME = 'DocCraftBookmarks';
const STORE_NAME = 'bookmarks';

export const getBookmarksDb = async () => {
  return openDB(DB_NAME, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'documentKey' });
      }
    },
  });
};

export const loadAppBookmarks = async (documentKey: string): Promise<AppBookmark[]> => {
  const db = await getBookmarksDb();
  try {
    const record = await db.get(STORE_NAME, documentKey);
    return Array.isArray(record?.bookmarks) ? (record.bookmarks as AppBookmark[]) : [];
  } finally { db.close?.(); }
};

export const saveAppBookmarks = async (
  documentKey: string,
  bookmarks: AppBookmark[],
): Promise<void> => {
  const db = await getBookmarksDb();
  try { await db.put(STORE_NAME, { documentKey, bookmarks }); }
  finally { db.close?.(); }
};

/** Custom bookmark destinations follow the physical page graph. The original
 * revision record remains available to history. A new revision must not
 * load an empty record just because its PDF hash changed. */
export async function transferAppBookmarks(
  previousKey: string, nextKey: string,
  before: PageGraph<PageNode> | null, after: PageGraph<PageNode> | null,
  beforePageCount: number, afterPageCount: number,
): Promise<void> {
  if (previousKey === nextKey || typeof indexedDB === 'undefined') return;
  const db = await getBookmarksDb();
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const record = await tx.store.get(previousKey);
    const items: AppBookmark[] = Array.isArray(record?.bookmarks) ? record.bookmarks : [];
    const indices = after ? new Map(after.pages.map((page, index) => [page.pageId, index + 1])) : null;
    const bookmarks = items.flatMap(item => {
      if (!Number.isInteger(item.pageNumber) || item.pageNumber < 1 || item.pageNumber > beforePageCount) return [];
      const pageId = before?.pages[item.pageNumber - 1]?.pageId;
      const pageNumber = pageId && indices ? indices.get(pageId)
        : !before && !after && beforePageCount === afterPageCount ? item.pageNumber : undefined;
      return pageNumber === undefined ? [] : [{ ...item, pageNumber }];
    });
    await tx.store.put({ documentKey: nextKey, bookmarks });
    await tx.done;
  } finally { db.close?.(); }
}
