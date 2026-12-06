import React from 'react';
import { Search, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useSessionStore } from '@/core/session/store';
import { useSearchStore } from '@/core/search/store';
import { patternProblem } from '@/core/search/searchIndexedPageText';
import type { SearchOptions } from '@/core/search/types';
import { Button } from '@/components/ui/Button';

export const SearchPanel: React.FC<{ onJump?: () => void }> = ({ onJump }) => {
  const { query, setQuery, hits, activeHitId, setActiveHit, clearSearch, nextHit, prevHit,
    isSearching, error, indexProgress, searchOptions, setSearchOptions, startSearch, isOverlayVisible, setOverlayVisible } =
    useSearchStore(useShallow((s) => ({
      query: s.query, setQuery: s.setQuery, hits: s.hits, activeHitId: s.activeHitId,
      setActiveHit: s.setActiveHit, clearSearch: s.clearSearch, nextHit: s.nextHit, prevHit: s.prevHit,
      isSearching: s.isSearching, error: s.error, indexProgress: s.indexProgress,
      searchOptions: s.searchOptions, setSearchOptions: s.setSearchOptions, startSearch: s.startSearch,
      isOverlayVisible: s.isOverlayVisible, setOverlayVisible: s.setOverlayVisible,
    })));
  const pageCount = useSessionStore((state) => state.pageCount);
  const [rangeInput, setRangeInput] = React.useState('');
  const [rangeError, setRangeError] = React.useState(false);
  const applyRange = (event: React.FormEvent) => {
    event.preventDefault();
    const match = rangeInput.trim().match(/^([0-9]+)(?:\s*[-–]\s*([0-9]+))?$/);
    const first = Number(match?.[1]);
    const last = Number(match?.[2] ?? match?.[1]);
    if (!match || first < 1 || last < first || last > pageCount) {
      setRangeError(true);
      return;
    }
    setRangeError(false);
    setSearchOptions({ ...searchOptions, pageRange: [first, last] });
  };
  React.useEffect(() => { startSearch(); }, [startSearch]);
  const toggleOption = (key: keyof SearchOptions) => setSearchOptions({ ...searchOptions, [key]: !searchOptions[key] });
  const patternError = searchOptions.usePattern ? patternProblem(query) : null;
  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (event.shiftKey) prevHit(); else nextHit();
  };

  const { matchIndex } = React.useMemo(() => {
    if (hits.length === 0) return { matchIndex: 0 };
    const idx = activeHitId ? hits.findIndex((h) => h.id === activeHitId) : -1;
    return {
      matchIndex: idx >= 0 ? idx + 1 : 0,
    };
  }, [hits, activeHitId]);

  React.useEffect(() => {
    if (!activeHitId) return;
    const cardEl = document.getElementById(`search-panel-hit-${activeHitId}`);
    cardEl?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [activeHitId]);

  const handleHitClick = (hitId: string) => {
    setOverlayVisible(true);
    setActiveHit(hitId);
    onJump?.();
  };

  const groupedHits = hits.reduce((acc, hit) => {
    if (!acc[hit.pageNumber]) acc[hit.pageNumber] = [];
    acc[hit.pageNumber].push(hit);
    return acc;
  }, {} as Record<number, typeof hits>);

  return (
    <div className="flex flex-col h-full min-h-0 bg-slate-50 dark:bg-slate-900">
      <div className="p-3 border-b border-slate-200 dark:border-slate-800 shrink-0 space-y-2">
        <div className="relative flex items-center">
          <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search in document..."
            aria-label="Search results query"
            aria-describedby={searchOptions.usePattern ? "find-pattern-help" : undefined}
            className="w-full h-9 pl-8 pr-8 text-sm rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          {query && (
            <button
              onClick={clearSearch}
              aria-label="Clear search"
              className="absolute right-2 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <details className="text-xs">
          <summary className="cursor-pointer py-1">Search options</summary>
          <div className="mt-1 flex flex-wrap gap-2">
            <label><input type="checkbox" checked={searchOptions.caseSensitive} onChange={() => toggleOption('caseSensitive')} /> Match case</label>
            <label><input type="checkbox" checked={searchOptions.wholeWord} onChange={() => toggleOption('wholeWord')} /> Whole words</label>
            <label><input type="checkbox" checked={Boolean(searchOptions.usePattern)} onChange={() => toggleOption('usePattern')} /> Pattern search</label>
          </div>
          <label className="mt-2 block"><input type="checkbox" checked={isOverlayVisible} onChange={(event) => setOverlayVisible(event.target.checked)} /> Highlight matches on the page</label>
          {pageCount > 0 && (
            <fieldset className="mt-2 space-y-1">
              <legend className="font-medium">Pages to search</legend>
              <button type="button" className="mr-2 underline" onClick={() => { setRangeInput(''); setRangeError(false); setSearchOptions({ ...searchOptions, pageRange: undefined }); }}>All pages</button>
              <button type="button" className="underline" onClick={() => {
                const page = useSessionStore.getState().viewState.currentPage;
                setRangeInput(String(page));
                setRangeError(false);
                setSearchOptions({ ...searchOptions, pageRange: [page, page] });
              }}>Current page</button>
              <form className="flex gap-1" onSubmit={applyRange}>
                <input aria-label="Page range" placeholder="e.g. 3-8" className="min-w-0 flex-1 rounded border px-1 dark:border-slate-700 dark:bg-slate-950" value={rangeInput} onChange={(event) => setRangeInput(event.target.value)} />
                <Button type="submit" size="sm" variant="secondary">Apply</Button>
              </form>
              {rangeError && <p role="status">Enter a page or an increasing range between 1 and {pageCount}.</p>}
              <p>Searching {searchOptions.pageRange ? 'page(s) ' + [...new Set(searchOptions.pageRange)].join('–') : 'all pages'}.</p>
            </fieldset>
          )}
          {searchOptions.usePattern && (
            <p id="find-pattern-help" className="mt-2 text-slate-600 dark:text-slate-300">
              Put * at the end to match different endings. For example, <code>PS-*</code> finds <code>PS-123</code> and <code>PS-456</code>.
            </p>
          )}
        </details>

        {query && indexProgress.totalPages > 0 && (
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span data-testid="search-panel-counter">
              {hits.length > 0 && matchIndex > 0
                ? `Result ${matchIndex} of ${hits.length}`
                : `${hits.length} result${hits.length !== 1 ? 's' : ''}`}
              {' · '}
              {indexProgress.indexedPages}/{indexProgress.totalPages} pages indexed
            </span>
            <div className="flex gap-1">
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                onClick={prevHit}
                disabled={hits.length === 0}
                title="Previous match (Shift+Enter, Shift+F3)"
              >
                <ChevronLeft className="w-4 h-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                onClick={nextHit}
                disabled={hits.length === 0}
                title="Next match (Enter, F3)"
              >
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-auto p-3 space-y-4">
        {isSearching && !patternError && (
          <div className="text-sm text-slate-500 text-center py-4">
            Searching indexed pages while background indexing continues ({indexProgress.indexedPages}/{indexProgress.totalPages})...
          </div>
        )}

        {indexProgress.failedPages > 0 && (
          <div className="text-xs text-amber-600 dark:text-amber-400 text-center">
            {indexProgress.failedPages} page{indexProgress.failedPages === 1 ? '' : 's'} could not be indexed.
          </div>
        )}

        {patternError && <p role="status" className="p-2 text-sm">{patternError}</p>}
        {!isSearching && query.trim() && hits.length === 0 && !patternError && !error && indexProgress.complete && (
          <div className="text-sm text-slate-500 text-center py-4">
            {indexProgress.failedPages || indexProgress.pagesWithoutText ? 'No matches in searchable text.' : 'No results found.'}
          </div>
        )}
        {!!indexProgress.pagesWithoutText && query && (
          <p className="text-xs text-slate-600 dark:text-slate-300">
            No searchable text on {indexProgress.pagesWithoutText} page(s). If they are scanned, use OCR to make them searchable.
          </p>
        )}
        {error && (
          <div className="text-sm text-red-600 dark:text-red-400 text-center py-4">{error}</div>
        )}

        {Object.entries(groupedHits).map(([pageStr, pageHits]) => {
          const pageNum = parseInt(pageStr, 10);
          return (
            <div key={pageNum} className="space-y-1">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500 pl-2">
                Page {pageNum}
              </div>
              {pageHits.map((hit) => {
                const isActive = hit.id === activeHitId;
                return (
                  <button
                    key={hit.id}
                    id={`search-panel-hit-${hit.id}`}
                    data-testid={isActive ? 'search-panel-hit-active' : 'search-panel-hit'}
                    onClick={() => handleHitClick(hit.id)}
                    className={`w-full text-left p-2 rounded-md text-sm transition-colors ${
                      isActive
                        ? 'bg-blue-100 dark:bg-blue-900/50 text-blue-900 dark:text-blue-100 border border-blue-300 dark:border-blue-700 ring-1 ring-blue-500/40 font-medium'
                        : 'hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-transparent'
                    }`}
                  >
                    {hit.snippet}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
};