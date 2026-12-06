import { create } from 'zustand';
import {
  EMPTY_SEARCH_INDEX_PROGRESS,
  type SearchHit,
  type SearchIndexProgress,
  type SearchOptions,
  type SearchState,
} from './types';

export interface SearchActions {
  setQuery: (query: string) => void;
  setIsSearching: (isSearching: boolean) => void;
  setHits: (hits: SearchHit[]) => void;
  setActiveHit: (id: string | null) => void;
  setActiveHitByIndex: (index: number) => SearchHit | null;
  setError: (error: string | null) => void;
  setIndexProgress: (progress: SearchIndexProgress) => void;
  clearSearch: () => void;
  nextHit: () => SearchHit | null;
  prevHit: () => SearchHit | null;
  setOverlayVisible: (visible: boolean) => void;
  toggleOverlayVisible: () => void;
}

export interface SearchNavigationRequest {
  hitId: string;
  pageNumber: number;
  revisionId: string | null;
}

function searchNavigation(hit: SearchHit, revisionId: string | null): SearchNavigationRequest {
  return { hitId: hit.id, pageNumber: hit.pageNumber, revisionId };
}

export function selectActiveHitProgress(state: SearchState): { index: number; count: number } {
  if (state.hits.length === 0) {
    return { index: 0, count: 0 };
  }
  const currentIndex = state.activeHitId
    ? state.hits.findIndex((h) => h.id === state.activeHitId)
    : -1;
  return {
    index: currentIndex >= 0 ? currentIndex + 1 : 0,
    count: state.hits.length,
  };
}

export function selectActiveHit(state: SearchState): SearchHit | null {
  if (!state.activeHitId || state.hits.length === 0) return null;
  return state.hits.find((h) => h.id === state.activeHitId) ?? null;
}

export const useSearchStore = create<SearchState & SearchActions & {
  navigationRequest: SearchNavigationRequest | null;
  searchOptions: SearchOptions;
  setSearchOptions: (options: SearchOptions) => void;
  started: boolean;
  startSearch: () => void;
  resetDocumentSearch: () => void;
  navigateOnFirstHit: boolean;
  preferredHitId: string | null;
}>((set) => ({
  query: '',
  started: false,
  startSearch: () => set({ started: true }),
  searchOptions: { caseSensitive: false, wholeWord: false, useRegex: false },
  setSearchOptions: (searchOptions) => set((state) => ({
    searchOptions, hits: [], activeHitId: null, preferredHitId: null, navigationRequest: null,
    navigateOnFirstHit: false, isSearching: Boolean(state.query.trim()),
  })),
  resetDocumentSearch: () => set({
    query: '', started: false, searchOptions: { caseSensitive: false, wholeWord: false, useRegex: false }, hits: [], activeHitId: null, preferredHitId: null, navigationRequest: null, error: null,
    navigateOnFirstHit: false, isSearching: false, indexProgress: { ...EMPTY_SEARCH_INDEX_PROGRESS },
  }),
  isSearching: false,
  hits: [],
  activeHitId: null,
  preferredHitId: null,
  navigationRequest: null,
  navigateOnFirstHit: false,
  error: null,
  isOverlayVisible: true,
  indexProgress: {
    ...EMPTY_SEARCH_INDEX_PROGRESS,
  },

  setQuery: (query) =>
    set((state) => {
      if (state.query === query) return state;
      return {
        query, started: state.started || Boolean(query.trim()), isSearching: Boolean(query.trim()), hits: [], activeHitId: null, preferredHitId: null, error: null, isOverlayVisible: true,
        navigationRequest: null, navigateOnFirstHit: Boolean(query.trim()),
      };
    }),

  setIsSearching: (isSearching) => set({ isSearching }),

  setHits: (hits) =>
    set((state) => {
      const remembered = state.preferredHitId ? hits.find((hit) => hit.id === state.preferredHitId) : null;
      const selected = remembered ?? (state.activeHitId ? hits.find((hit) => hit.id === state.activeHitId) : null);
      const firstHit = hits[0];
      return {
        hits,
        activeHitId: selected?.id ?? firstHit?.id ?? null,
        // A new query may reveal its first result. Re-indexing an edited PDF
        // only updates the matches and must not move the reader back to one.
        ...(state.navigateOnFirstHit && firstHit ? {
          navigationRequest: searchNavigation(firstHit, state.indexProgress.revisionId),
          navigateOnFirstHit: false,
          preferredHitId: firstHit.id,
        } : {}),
      };
    }),

  setActiveHit: (id) => set((state) => {
    const hit = state.hits.find((candidate) => candidate.id === id);
    return {
      activeHitId: id,
      preferredHitId: hit?.id ?? null,
      navigationRequest: hit ? searchNavigation(hit, state.indexProgress.revisionId) : null,
      navigateOnFirstHit: false,
    };
  }),

  setActiveHitByIndex: (index) => {
    let targetHit: SearchHit | null = null;
    set((state) => {
      if (state.hits.length === 0) return state;
      const zeroBasedIndex = Math.max(0, Math.min(index - 1, state.hits.length - 1));
      targetHit = state.hits[zeroBasedIndex] ?? null;
      return {
        activeHitId: targetHit?.id ?? null,
        preferredHitId: targetHit?.id ?? null,
        navigationRequest: targetHit ? searchNavigation(targetHit, state.indexProgress.revisionId) : null,
        navigateOnFirstHit: false,
      };
    });
    return targetHit;
  },

  setError: (error) => set({ error }),
  setIndexProgress: (indexProgress) =>
    set({ indexProgress: { ...indexProgress } }),

  setOverlayVisible: (isOverlayVisible) => set({ isOverlayVisible }),
  toggleOverlayVisible: () =>
    set((state) => ({ isOverlayVisible: !state.isOverlayVisible })),

  clearSearch: () => set({
    query: '',
    hits: [],
    activeHitId: null,
    preferredHitId: null,
    navigationRequest: null,
    navigateOnFirstHit: false,
    isSearching: false,
    error: null,
    isOverlayVisible: true,
  }),

  nextHit: () => {
    let nextHitItem: SearchHit | null = null;
    set((state) => {
      if (state.hits.length === 0) return state;
      const currentIndex = state.hits.findIndex((h) => h.id === state.activeHitId);
      const nextIndex = currentIndex === -1 || currentIndex === state.hits.length - 1 ? 0 : currentIndex + 1;
      nextHitItem = state.hits[nextIndex] ?? null;
      return {
        activeHitId: nextHitItem?.id ?? null,
        preferredHitId: nextHitItem?.id ?? null,
        navigationRequest: nextHitItem ? searchNavigation(nextHitItem, state.indexProgress.revisionId) : null,
        navigateOnFirstHit: false,
      };
    });
    return nextHitItem;
  },

  prevHit: () => {
    let prevHitItem: SearchHit | null = null;
    set((state) => {
      if (state.hits.length === 0) return state;
      const currentIndex = state.hits.findIndex((h) => h.id === state.activeHitId);
      const prevIndex = currentIndex === -1 || currentIndex === 0 ? state.hits.length - 1 : currentIndex - 1;
      prevHitItem = state.hits[prevIndex] ?? null;
      return {
        activeHitId: prevHitItem?.id ?? null,
        navigationRequest: prevHitItem ? searchNavigation(prevHitItem, state.indexProgress.revisionId) : null,
        navigateOnFirstHit: false,
      };
    });
    return prevHitItem;
  },
}));
