import { useRef } from 'react';
import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { VirtualizerHandle } from 'virtua';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import type { ViewState } from '@/core/session/types';
import { useWorkspaceViewport } from '../useWorkspaceViewport';

describe('continuous PDF page navigation', () => {
  it('honors an explicit jump to a visible page without snapping on a manual scroll', () => {
    const snapshot = useSessionStore.getState();
    const doc = {} as PDFDocumentProxy;
    const scrollToIndex = vi.fn();
    // Page 4 occupies 900–1200. It is fully visible at offset 400, but
    // the middle of the 800px viewport is still inside page 3.
    const list = {
      scrollOffset: 400,
      viewportSize: 800,
      getItemOffset: (index: number) => index * 300,
      getItemSize: () => 300,
      findItemIndex: (offset: number) => Math.floor(offset / 300),
      scrollToIndex,
    } as unknown as VirtualizerHandle;
    const viewState: ViewState = {
      ...snapshot.viewState, currentPage: 3, viewMode: 'continuous',
    };
    useSessionStore.setState({ documentKey: 'navigation-test', pageCount: 5, viewState });
    let onManualScroll: ((offset: number) => void) | undefined;
    function Harness() {
      const containerRef = useRef<HTMLDivElement>(null);
      const listRef = useRef<VirtualizerHandle>(list);
      const state = useSessionStore((session) => session.viewState);
      const viewport = useWorkspaceViewport({
        containerRef, listRef, pdf: doc, documentKey: 'navigation-test',
        generation: getDocumentSessionGeneration(), pageGraph: null, viewState: state,
      });
      onManualScroll = (offset) => {
        viewport.onScrollGesture();
        viewport.onScroll(offset);
      };
      return <div ref={containerRef}><div data-vlist-wrapper /></div>;
    }
    const mounted = render(<Harness />);
    try {
      act(() => useSessionStore.getState().setPage(4));
      expect(scrollToIndex).toHaveBeenCalledExactlyOnceWith(3, { align: 'start', offset: 0 });

      act(() => onManualScroll?.(400));
      expect(useSessionStore.getState().viewState.currentPage).toBe(3);
      expect(scrollToIndex).toHaveBeenCalledTimes(1);
    } finally {
      mounted.unmount();
      useSessionStore.setState(snapshot);
    }
  });
});
