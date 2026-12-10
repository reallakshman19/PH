import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { VirtualizerHandle } from 'virtua';
import type { PageGraph, PageNode } from '@/core/pages/types';
import { useScrollVelocityStore } from '@/core/renderer/scrollVelocityStore';
import { getDocumentSessionGeneration, useSessionStore } from '@/core/session/store';
import type { ViewState } from '@/core/session/types';
import { sameWorkspacePageLayout, sameWorkspaceSpread } from './workspaceRevisionLayout';
import { retainedViewportOffsets, clampViewportOffset } from './workspaceViewportAnchor';

interface Viewport {
  root: HTMLElement;
  doc: PDFDocumentProxy;
  documentKey: string | null;
  generation: number;
  mode: ViewState['viewMode'];
  pageNumber: number;
  page: PageNode | undefined;
  layout: PageGraph<PageNode> | null;
  zoom: number;
  offset: number;
  horizontalOffset: number;
  navigationEpoch: number;
  programmaticScroll: boolean;
  restoringRevision: boolean;
}

export function useWorkspaceViewport({
  containerRef,
  listRef,
  pdf,
  keepRevisionLayout,
  documentKey,
  generation,
  pageGraph,
  viewState,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  listRef: RefObject<VirtualizerHandle | null>;
  pdf: PDFDocumentProxy | null;
  keepRevisionLayout?: boolean;
  documentKey: string | null;
  generation: number;
  pageGraph: PageGraph<PageNode> | null;
  viewState: ViewState;
}) {
  const viewportRef = useRef<Viewport | null>(null);
  const { currentPage, viewMode, zoom } = viewState;
  const page = pageGraph?.pages[currentPage - 1];

  useLayoutEffect(() => {
    const root = containerRef.current?.querySelector<HTMLElement>('[data-vlist-wrapper]');
    if (!root) return;
    const previous = viewportRef.current;
    const stableLayout = keepRevisionLayout && previous?.root === root
      && previous.generation === generation && previous.mode === viewMode && previous.zoom === zoom
      && sameWorkspacePageLayout(previous.layout, pageGraph);
    if (!pdf) {
      // During an eligible replacement, only geometry survives. Continue
      // observing manual scrolling; never issue an imperative scroll here.
      if (stableLayout && previous) {
        previous.documentKey = documentKey;
        previous.layout = pageGraph;
        previous.restoringRevision = false;
        previous.programmaticScroll = false;
      }
      return;
    }
    const sameViewport = previous?.root === root && (previous.doc === pdf || stableLayout)
      && previous.generation === generation && previous.mode === viewMode;
    const samePage = previous?.page?.pageId === page?.pageId
      && (page !== undefined || previous?.pageNumber === currentPage);
    const sameSpread = viewMode === 'two-page' && stableLayout && previous
      && sameWorkspaceSpread(previous.pageNumber, currentPage);
    if (sameViewport && ((samePage && previous.pageNumber === currentPage) || sameSpread)) {
      // Activating the other page of the visible spread is selection, not navigation.
      if (sameSpread) {
        previous.pageNumber = currentPage;
        previous.offset = root.scrollTop;
        previous.horizontalOffset = root.scrollLeft;
      }
      previous.documentKey = documentKey;
      previous.doc = pdf;
      previous.layout = pageGraph;
      previous.page = page;
      previous.zoom = zoom;
      return;
    }

    const { offset, horizontalOffset } = retainedViewportOffsets(previous, {generation, mode:viewMode, page, zoom});
    const isRevisionSwap = previous?.generation === generation
      && (previous.documentKey !== documentKey || previous.doc !== pdf);
    // A deliberate page jump on the same host should not reset an existing horizontal pan.
    const horizontal = previous?.root === root && !isRevisionSwap ? root.scrollLeft : horizontalOffset;
    const list = listRef.current;
    const viewport: Viewport = {
      root, doc: pdf, documentKey, generation, mode: viewMode,
      pageNumber: currentPage, page, layout: pageGraph, zoom, offset, horizontalOffset: horizontal,
      navigationEpoch: 0,
      programmaticScroll: false,
      restoringRevision: false,
    };
    viewportRef.current = viewport;
    const epoch = viewport.navigationEpoch;
    const ownsRestore = () => viewportRef.current === viewport && viewport.navigationEpoch === epoch
      && root.isConnected && getDocumentSessionGeneration() === generation
      && useSessionStore.getState().documentKey === documentKey;
    const restoreHorizontal = () => {
      const target = clampViewportOffset(horizontal, root.scrollWidth, root.clientWidth);
      if (Math.abs(root.scrollLeft-target)>1) root.scrollLeft=target;
    };

    if (viewMode === 'continuous' && list) {
      const pageIndex = currentPage - 1;
      // Natural scrolling updates the tracked page before setting session state
      // and exits above. An explicit jump must settle even if most of its page
      // is already visible: visibility alone does not make it the active page.
      viewport.programmaticScroll = list.scrollOffset !== 0 || pageIndex > 0 || offset !== 0;
      const scrollHost = root;
      if (!sameViewport && isRevisionSwap && scrollHost instanceof HTMLElement) {
        // Virtua's imperative scroll retries as estimated page sizes change,
        // even after a reader has started scrolling. During a PDF revision
        // swap own those retries here so a wheel/pointer gesture can stop them.
        viewport.restoringRevision = true;
        let attempts = 0;
        let settled = 0;
        const restoreRevision = () => {
          const currentList = listRef.current;
          if (!ownsRestore() || !viewport.restoringRevision || !currentList) return;
          attempts += 1;
          if (currentList.viewportSize > 0) {
            const target = clampViewportOffset(currentList.getItemOffset(pageIndex) + offset, scrollHost.scrollHeight, scrollHost.clientHeight);
            restoreHorizontal();
            if (Math.abs(scrollHost.scrollTop - target) > 1) {
              scrollHost.scrollTop = target;
              settled = 0;
            } else {
              settled += 1;
            }
          }
          if (attempts < 16 && settled < 4) requestAnimationFrame(restoreRevision);
          else { viewport.restoringRevision = false; viewport.programmaticScroll = false; }
        };
        requestAnimationFrame(restoreRevision);
        return;
      }
      const restore = () => {
        const currentList = listRef.current;
        if (!ownsRestore() || !currentList) return;
        if (currentList.viewportSize === 0 && root.clientHeight > 0) {
          // The initial list contains only size estimates. A scroll request
          // made before Virtua measures the viewport can be clamped to zero.
          requestAnimationFrame(restore);
          return;
        }
        currentList.scrollToIndex(pageIndex, { align: 'start', offset });
        if (isRevisionSwap) restoreHorizontal();
      };
      if (sameViewport) restore();
      else requestAnimationFrame(restore);
    } else {
      root.scrollTop = clampViewportOffset(offset,root.scrollHeight,root.clientHeight);
      if (isRevisionSwap) restoreHorizontal();
    }
  }, [containerRef, listRef, pdf, keepRevisionLayout, documentKey, generation, currentPage, page, pageGraph, viewMode, zoom]);

  const updateFromScroll = useCallback((offset: number) => {
    const viewport = viewportRef.current;
    const list = listRef.current;
    const session = useSessionStore.getState();
    if (!viewport?.root.isConnected || !list || viewport.generation !== getDocumentSessionGeneration()
      || viewport.documentKey !== session.documentKey || viewport.mode !== session.viewState.viewMode
      || viewport.pageNumber !== session.viewState.currentPage) return;

    // Use the current virtual layout. When a page was requested explicitly,
    // only its offset is updated while the scroller moves toward it.
    const pageIndex = viewport.programmaticScroll ? viewport.pageNumber - 1
      : list.findItemIndex(offset + list.viewportSize / 2);
    const pageNumber = pageIndex + 1;
    if (pageNumber < 1 || pageNumber > session.pageCount) return;
    if (viewport.restoringRevision) return; // Do not overwrite the captured anchor with transient layout estimates.
    viewport.offset = offset - list.getItemOffset(pageIndex);
    viewport.horizontalOffset = viewport.root.scrollLeft;
    if (pageNumber === viewport.pageNumber) return;
    viewport.pageNumber = pageNumber;
    viewport.page = session.pageGraph?.pages[pageIndex];
    session.setPage(pageNumber);
  }, [listRef]);

  const onScroll = useCallback((offset: number) => {
    useScrollVelocityStore.getState().recordScroll(offset);
    updateFromScroll(offset);
  }, [updateFromScroll]);

  const onScrollEnd = useCallback(() => {
    const viewport = viewportRef.current;
    const list = listRef.current;
    if (viewport && list) {
      updateFromScroll(list.scrollOffset);
      if (!viewport.restoringRevision) viewport.programmaticScroll = false;
    }
  }, [listRef, updateFromScroll]);

  const onHostScroll = useCallback(() => {
    const viewport=viewportRef.current;
    const session=useSessionStore.getState();
    if (!viewport?.root.isConnected || viewport.restoringRevision || viewport.generation!==getDocumentSessionGeneration()
      || viewport.documentKey!==session.documentKey || viewport.mode!==session.viewState.viewMode) return;
    viewport.horizontalOffset=viewport.root.scrollLeft;
    if (viewport.mode!=='continuous') viewport.offset=viewport.root.scrollTop;
  }, []);

  const onProgrammaticScroll = useCallback(() => {
    const viewport = viewportRef.current;
    if (viewport) viewport.programmaticScroll = true;
  }, []);

  const onScrollGesture = useCallback(() => {
    const viewport = viewportRef.current;
    if (viewport) {
      viewport.navigationEpoch += 1;
      viewport.restoringRevision = false;
      viewport.programmaticScroll = false;
    }
  }, []);

  return { onScroll, onScrollEnd, onScrollGesture, onProgrammaticScroll, onHostScroll };
}
