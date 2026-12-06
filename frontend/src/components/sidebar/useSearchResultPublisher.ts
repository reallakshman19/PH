import React from 'react';

import type {
  PageGraph,
  PageId,
  PageNode,
} from '@/core/pages/types';
import { SearchIndexer } from '@/core/search/indexer';
import {
  IncrementalSearchResults,
} from '@/core/search/incrementalResults';
import { useSearchStore } from '@/core/search/store';
import {
  EMPTY_SEARCH_INDEX_PROGRESS,
  type SearchHit,
  type SearchIndexProgress,
  type SearchOptions,
} from '@/core/search/types';

interface UseSearchResultPublisherInput {
  activeRevisionId: string | null;
  pageGraph: PageGraph<PageNode> | null;
  setHits: (hits: SearchHit[]) => void;
  setIndexProgress:
    (progress: SearchIndexProgress) => void;
  setIsSearching:
    (isSearching: boolean) => void;
}

export function useSearchResultPublisher(
  input: UseSearchResultPublisherInput,
) {
  const {
    activeRevisionId,
    pageGraph,
    setHits,
    setIndexProgress,
    setIsSearching,
  } = input;
  const incrementalResultsRef =
    React.useRef(
      new IncrementalSearchResults(),
    );
  const publishProgress = React.useCallback(() => {
    const state = useSearchStore.getState();
    const progress = activeRevisionId && pageGraph
      ? SearchIndexer.getProgress(activeRevisionId, pageGraph, state.searchOptions.pageRange)
      : EMPTY_SEARCH_INDEX_PROGRESS;
    setIndexProgress(progress);
    setIsSearching(Boolean(state.query.trim()) && !progress.complete && !state.error);
    return progress;
  }, [activeRevisionId, pageGraph, setIndexProgress, setIsSearching]);

  const publishSearchResults =
    React.useCallback((
      searchQuery: string,
      options:
        SearchOptions =
          useSearchStore.getState().searchOptions,
    ) => {
      if (
        !activeRevisionId
        || !pageGraph
      ) {
        incrementalResultsRef
          .current
          .clear();
        setHits([]);
        setIndexProgress({
          ...EMPTY_SEARCH_INDEX_PROGRESS,
        });
        setIsSearching(false);
        return;
      }

      SearchIndexer.prepareRevision(
        activeRevisionId,
        pageGraph,
      );
      publishProgress();

      setHits(
        incrementalResultsRef.current
          .rebuild(
            activeRevisionId,
            pageGraph,
            searchQuery,
            options,
          ),
      );
    }, [activeRevisionId, pageGraph, setHits, setIndexProgress, setIsSearching, publishProgress]);

  const publishIndexedPageResults =
    React.useCallback((
      pageId: PageId,
      pageNumber: number,
    ) => {
      if (
        !activeRevisionId
        || !pageGraph
      ) {
        return;
      }

      const searchQuery =
        useSearchStore
          .getState()
          .query;
      if (!searchQuery.trim()) {
        setIsSearching(false);
        return;
      }

      const nextHits =
        incrementalResultsRef.current
          .updatePage(
            activeRevisionId,
            pageGraph,
            pageId,
            pageNumber,
            searchQuery,
            useSearchStore.getState().searchOptions,
          );
      if (nextHits === null) {
        publishSearchResults(
          searchQuery,
        );
        return;
      }

      setHits(nextHits);
      publishProgress();
    }, [
      activeRevisionId,
      pageGraph,
      setHits,
      setIsSearching,
      publishProgress,
      publishSearchResults,
    ]);

  return {
    publishSearchResults,
    publishIndexedPageResults,
    publishProgress,
  };
}
