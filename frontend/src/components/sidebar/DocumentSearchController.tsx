import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useSearchStore } from '@/core/search/store';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import {
  indexPdfDocumentIncrementally,
} from '@/adapters/pdf-renderer/IncrementalSearchIndexer';
import {
  acquireActivePdfDocumentLease,
} from '@/adapters/pdf-renderer/activePdfDocumentLease';
import { SearchIndexer } from '@/core/search/indexer';
import {
  EMPTY_SEARCH_INDEX_PROGRESS,
} from '@/core/search/types';
import {
  useSearchResultPublisher,
} from './useSearchResultPublisher';
import { error as logError } from '@/core/logger/service';
import { useToastStore } from '@/core/toast/store';
import { isOperationCancelledError } from '@/core/cancellation/operationCancellation';

export function DocumentSearchController() {
  const {
    documentKey,
    workingBytes,
    revisionStoreId,
    originalRevisionId,
    activeRevisionId,
    pageGraph,
  } = useSessionStore(useShallow((state) => ({
    documentKey: state.documentKey,
    workingBytes: state.workingBytes,
    revisionStoreId: state.revisionStoreId,
    originalRevisionId: state.originalRevisionId,
    activeRevisionId: state.activeRevisionId,
    pageGraph: state.pageGraph,
  })));
  const { query, searchOptions, started, setHits, setIsSearching, setError, setIndexProgress } =
    useSearchStore(useShallow((state) => ({
      query: state.query,
      searchOptions: state.searchOptions,
      started: state.started,
      setHits: state.setHits,
      setIsSearching: state.setIsSearching,
      setError: state.setError,
      setIndexProgress: state.setIndexProgress,
    })));
  const documentGeneration = useSessionStore(getDocumentSessionGeneration);
  const previousDocument = React.useRef(documentGeneration);
  React.useLayoutEffect(() => {
    if (previousDocument.current !== documentGeneration) {
      previousDocument.current = documentGeneration;
      useSearchStore.getState().resetDocumentSearch();
    }
  }, [documentGeneration]);

  const addToast = useToastStore((state) => state.addToast);
  const indexAbortControllerRef = React.useRef<AbortController | null>(null);

  const {
    publishSearchResults,
    publishIndexedPageResults,
    publishProgress,
  } = useSearchResultPublisher({
    activeRevisionId,
    pageGraph,
    setHits,
    setIndexProgress,
    setIsSearching,
  });

  React.useEffect(() => {
    if (
      !useSearchStore.getState().started
      || !documentKey
      || !activeRevisionId
      || !pageGraph
    ) {
      setIndexProgress({
        ...EMPTY_SEARCH_INDEX_PROGRESS,
      });
      return;
    }

    const controller =
      new AbortController();
    indexAbortControllerRef.current
      ?.abort(
        'Search index priority changed',
      );
    indexAbortControllerRef.current =
      controller;

    setError(null);
    SearchIndexer.prepareRevision(
      activeRevisionId,
      pageGraph,
    );
    publishSearchResults(
      useSearchStore.getState().query,
    );

    let lease:
      Awaited<
        ReturnType<
          typeof acquireActivePdfDocumentLease
        >
      > = null;

    const run = async () => {
      try {
        lease =
          await acquireActivePdfDocumentLease(
            {
              documentKey,
              workingBytes,
              revisionStoreId,
              originalRevisionId,
              activeRevisionId,
            },
            controller.signal,
          );
        if (!lease) return;

        await indexPdfDocumentIncrementally({
          doc: lease.doc,
          revisionId:
            activeRevisionId,
          pageGraph,
          currentPage: useSessionStore.getState().viewState.currentPage,
          nearbyRadius: 2,
          batchSize: 2,
          signal: controller.signal,
          onPageIndexed: ({
            pageId,
            pageNumber,
          }) => {
            if (controller.signal.aborted || (getDocumentSessionGeneration() !== documentGeneration || useSessionStore.getState().activeRevisionId !== activeRevisionId)) return;
            publishIndexedPageResults(
              pageId,
              pageNumber,
            );
          },
          onProgress: () => {
            if (!controller.signal.aborted && getDocumentSessionGeneration() === documentGeneration && useSessionStore.getState().activeRevisionId === activeRevisionId) {
              publishProgress();
            }
          },
        });
      } catch (indexError) {
        if (
          isOperationCancelledError(
            indexError,
          )
          || controller.signal.aborted
        ) {
          return;
        }
        const message =
          indexError instanceof Error
            ? indexError.message
            : String(indexError);
        setError(message);
        logError(
          'pdf-renderer',
          'Incremental search indexing failed',
          { error: message },
        );
        addToast({
          type: 'error',
          title: 'Search Index Failed',
          message,
        });
      } finally {
        await lease?.release();
        if (
          indexAbortControllerRef.current
          === controller
          && !controller.signal.aborted
          && getDocumentSessionGeneration() === documentGeneration && useSessionStore.getState().activeRevisionId === activeRevisionId
        ) {
          indexAbortControllerRef.current =
            null;
          publishProgress();
        }
      }
    };

    void run();

    return () => {
      controller.abort(
        'Active search document changed',
      );
    };
  }, [
    documentKey,
    documentGeneration,
    workingBytes,
    revisionStoreId,
    originalRevisionId,
    activeRevisionId,
    pageGraph,
    started,
    publishSearchResults,
    publishIndexedPageResults,
    publishProgress,
    setError,
    setIndexProgress,
    setIsSearching,
    addToast,
  ]);

  React.useEffect(() => {
    if (!started) return;
    const timer = window.setTimeout(() => {
      const current = useSearchStore.getState();
      if (current.query === query && current.searchOptions === searchOptions && getDocumentSessionGeneration() === documentGeneration && useSessionStore.getState().activeRevisionId === activeRevisionId) {
        publishSearchResults(query, searchOptions);
      }
    }, 160);
    return () => window.clearTimeout(timer);
  }, [query, searchOptions, publishSearchResults, started, activeRevisionId, documentGeneration]);

  return null;
}
