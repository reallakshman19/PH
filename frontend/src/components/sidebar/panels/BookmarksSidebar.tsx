import React from 'react';
import { v4 as uuidv4 } from 'uuid';
import { Bookmark, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useShallow } from 'zustand/react/shallow';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import { warn } from '@/core/logger/service';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import {
  acquireActivePdfDocumentLease,
} from '@/adapters/pdf-renderer/activePdfDocumentLease';
import {
  isOperationCancelledError,
} from '@/core/cancellation/operationCancellation';
import { loadAppBookmarks, saveAppBookmarks } from '@/core/bookmarks/persistence';
import type { AppBookmark } from '@/core/bookmarks/types';

const BookmarksSidebar: React.FC = () => {
  const {
    workingBytes,
    documentKey,
    revisionStoreId,
    originalRevisionId,
    activeRevisionId,
    viewState,
    setPage,
  } = useSessionStore(useShallow((state) => ({
    workingBytes: state.workingBytes,
    documentKey: state.documentKey,
    revisionStoreId: state.revisionStoreId,
    originalRevisionId: state.originalRevisionId,
    activeRevisionId: state.activeRevisionId,
    viewState: state.viewState,
    setPage: state.setPage,
  })));

  const [nativeBookmarks, setNativeBookmarks] = React.useState<
    Array<{ id: string; title: string; pageNumber: number | null; depth: number }>
  >([]);
  const [customSnapshot, setCustomSnapshot] = React.useState<{ key: string; generation: number; bookmarks: AppBookmark[] } | null>(null);
  const [title, setTitle] = React.useState('');

  React.useEffect(() => {
    const controller = new AbortController();

    const load = async () => {
      if (!workingBytes && !activeRevisionId) {
        setNativeBookmarks([]);
        return;
      }

      let lease: Awaited<
        ReturnType<typeof acquireActivePdfDocumentLease>
      > = null;

      try {
        lease = await acquireActivePdfDocumentLease({
          documentKey,
          workingBytes,
          revisionStoreId,
          originalRevisionId,
          activeRevisionId,
        }, controller.signal);
        if (!lease) {
          setNativeBookmarks([]);
          return;
        }

        const outline = await PdfRendererAdapter.getOutlineFlat(
          lease.doc,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setNativeBookmarks(outline);
        }
      } catch (loadError) {
        if (
          isOperationCancelledError(loadError)
          || controller.signal.aborted
        ) {
          return;
        }
        setNativeBookmarks([]);
      } finally {
        await lease?.release();
      }
    };

    void load();
    return () => {
      controller.abort('Bookmarks sidebar document changed or unmounted');
    };
  }, [
    workingBytes,
    documentKey,
    revisionStoreId,
    originalRevisionId,
    activeRevisionId,
  ]);

  const generation = useSessionStore(() => getDocumentSessionGeneration());
  const customBookmarks = customSnapshot?.key === documentKey && customSnapshot.generation === generation ? customSnapshot.bookmarks : [];
  React.useEffect(() => {
    let cancelled = false;
    if (documentKey) {
      void loadAppBookmarks(documentKey).then(bookmarks => {
        if (!cancelled && getDocumentSessionGeneration() === generation
          && useSessionStore.getState().documentKey === documentKey) setCustomSnapshot({ key: documentKey, generation, bookmarks });
      }).catch(error => warn('session', 'Unable to load custom bookmarks', { documentKey, reason: String(error) }));
    }
    return () => { cancelled = true; };
  }, [documentKey, generation]);

  const persistCustomBookmarks = async (next: AppBookmark[]) => {
    if (documentKey) {
      setCustomSnapshot({ key: documentKey, generation, bookmarks: next });
      await saveAppBookmarks(documentKey, next);
    }
  };

  const addBookmark = async () => {
    if (!documentKey) return;
    const next: AppBookmark = {
      id: uuidv4(),
      title: title.trim() || `Page ${viewState.currentPage}`,
      pageNumber: viewState.currentPage,
      createdAt: Date.now(),
    };
    await persistCustomBookmarks([...customBookmarks, next]);
    setTitle('');
  };

  const removeBookmark = async (id: string) => {
    await persistCustomBookmarks(customBookmarks.filter((bookmark) => bookmark.id !== id));
  };

  if (!workingBytes && !activeRevisionId) {
    return (
      <div className="h-full flex items-center justify-center p-4">
        <div className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-5 text-center">
          <div className="mx-auto mb-3 h-10 w-10 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 flex items-center justify-center">
            <Bookmark className="w-5 h-5" />
          </div>
          <div className="text-sm font-medium text-slate-800 dark:text-slate-100">Bookmarks</div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Open a PDF to view outline and add app bookmarks.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-3 space-y-4 overflow-y-auto h-full">
      <div className="space-y-2 rounded-lg border border-slate-200 dark:border-slate-800 p-3 bg-white dark:bg-slate-950">
        <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Add bookmark for current page
        </div>
        <input
          type="text"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={`Page ${viewState.currentPage}`}
          className="w-full rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <Button size="sm" onClick={() => void addBookmark()}>
          <Plus className="w-4 h-4 mr-1" />
          Add Bookmark
        </Button>
      </div>

      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          My bookmarks
        </div>
        {customBookmarks.length === 0 && (
          <div className="text-sm text-slate-500 dark:text-slate-400">
            No custom bookmarks yet.
          </div>
        )}
        {customBookmarks.map((bookmark) => (
          <div
            key={bookmark.id}
            className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3 flex items-start justify-between gap-3"
          >
            <button
              className="text-left flex-1 focus:outline-none focus:ring-2 focus:ring-blue-500 rounded"
              onClick={() => setPage(bookmark.pageNumber)}
            >
              <div className="text-sm text-slate-800 dark:text-slate-100">{bookmark.title}</div>
              <div className="text-xs text-slate-500">Page {bookmark.pageNumber}</div>
            </button>
            <Button variant="ghost" size="icon" onClick={() => void removeBookmark(bookmark.id)}>
              <Trash2 className="w-4 h-4 text-red-500" />
            </Button>
          </div>
        ))}
      </div>

      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Native outline
        </div>
        {nativeBookmarks.length === 0 && (
          <div className="text-sm text-slate-500 dark:text-slate-400">
            No native outline/bookmarks found.
          </div>
        )}
        {nativeBookmarks.map((bookmark) => (
          <button
            key={bookmark.id}
            className="w-full text-left rounded-md px-3 py-2 hover:bg-slate-100 dark:hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            style={{ paddingLeft: `${12 + bookmark.depth * 14}px` }}
            onClick={() => {
              if (bookmark.pageNumber) setPage(bookmark.pageNumber);
            }}
          >
            <div className="text-sm text-slate-800 dark:text-slate-100">{bookmark.title}</div>
            <div className="text-xs text-slate-500">
              {bookmark.pageNumber ? `Page ${bookmark.pageNumber}` : 'Destination unavailable'}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};

export default BookmarksSidebar;
