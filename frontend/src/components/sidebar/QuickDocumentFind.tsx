import type { RefObject } from 'react';
import { ChevronDown, ChevronUp, List, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { selectActiveHitProgress, useSearchStore } from '@/core/search/store';

export function QuickDocumentFind({ inputRef, onResults, onEscape }: {
  inputRef: RefObject<HTMLInputElement | null>;
  onResults: () => void;
  onEscape?: () => void;
}) {
  const { query, setQuery, clearSearch, nextHit, prevHit, showHighlights, index, count, isSearching } = useSearchStore(
    useShallow((state) => ({
      query: state.query,
      setQuery: state.setQuery,
      clearSearch: state.clearSearch,
      nextHit: state.nextHit,
      prevHit: state.prevHit,
      showHighlights: state.setOverlayVisible,
      isSearching: state.isSearching,
      ...selectActiveHitProgress(state),
    })),
  );
  const control = 'shrink-0 rounded px-1.5 py-1 hover:bg-slate-200 focus-visible:outline focus-visible:outline-blue-500 disabled:opacity-35 dark:hover:bg-slate-700';
  return (
    <div role="search" aria-label="Quick document find" className="flex min-w-0 flex-1 items-center gap-0.5 rounded-md border border-slate-200 px-1 text-xs dark:border-slate-700">
      <input
        ref={inputRef}
        aria-label="Find in document"
        placeholder="Find in document"
        type="search"
        inputMode="search"
        autoComplete="off"
        className="h-8 min-w-0 flex-1 bg-transparent px-1 outline-none focus-visible:ring-1 focus-visible:ring-blue-500 [&::-webkit-search-cancel-button]:hidden"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (onEscape) onEscape();
            else event.currentTarget.blur();
          } else if (event.key === 'Enter') {
            event.preventDefault();
            showHighlights(true);
            if (event.shiftKey) prevHit(); else nextHit();
          }
        }}
      />
      {Boolean(query.trim()) && (
        <>
          <span data-testid="topnav-search-match-badge" className="shrink-0 tabular-nums" title={isSearching ? 'Searching more pages' : undefined}>
            {count ? index : 0}/{count}{isSearching ? '+' : ''}
          </span>
          <button type="button" className={control} aria-label="Previous match" disabled={!count} onClick={() => { showHighlights(true); prevHit(); }}><ChevronUp size={14} /></button>
          <button type="button" className={control} aria-label="Next match" disabled={!count} onClick={() => { showHighlights(true); nextHit(); }}><ChevronDown size={14} /></button>
        </>
      )}
      <button type="button" className={control} aria-label="Show search results" title="Show search results" onClick={onResults}><List size={15} /></button>
      {query && <button type="button" className={control} aria-label="Clear find" onClick={() => { clearSearch(); inputRef.current?.focus(); }}><X size={14} /></button>}
    </div>
  );
}
