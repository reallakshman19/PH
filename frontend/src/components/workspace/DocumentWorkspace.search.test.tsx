import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { DocumentWorkspace } from './DocumentWorkspace';
import '@/core/annotations/register-all';
import { useSearchStore } from '@/core/search/store';
import { useSessionStore } from '@/core/session/store';
import { useEditorStore } from '@/core/editor/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { usePipingTableStore } from '@/core/pipeline-geometry/table-store/pipingTableStore';
import type { SearchHit } from '@/core/search/types';

vi.mock('@/adapters/pdf-renderer/PdfRendererAdapter', () => {
  const doc = {
    numPages: 5,
    getPage: vi.fn().mockResolvedValue({
      getViewport: vi.fn().mockReturnValue({ width: 800, height: 1100 }),
      render: vi.fn().mockReturnValue({ promise: Promise.resolve() }),
      getTextContent: vi.fn().mockResolvedValue({ items: [] }),
      cleanup: vi.fn(),
    }),
  };

  return {
    PdfRendererAdapter: {
      acquireDocument: vi.fn().mockResolvedValue({
        doc,
        cacheKey: 'search-test-doc',
        release: vi.fn().mockResolvedValue(undefined),
      }),
      acquireDocumentSource: vi.fn().mockResolvedValue({
        doc,
        cacheKey: 'search-test-doc',
        release: vi.fn().mockResolvedValue(undefined),
      }),
      renderPage: vi.fn(),
      getPageTextItems: vi.fn().mockResolvedValue([]),
      getThumbnail: vi.fn(),
    },
  };
});

vi.mock('pdfjs-dist', () => ({
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 5,
      getPage: vi.fn().mockResolvedValue({
        getViewport: vi.fn().mockReturnValue({ width: 800, height: 1100 }),
        render: vi.fn().mockReturnValue({ promise: Promise.resolve() }),
        getTextContent: vi.fn().mockResolvedValue({ items: [] }),
      }),
      destroy: vi.fn(),
    }),
  })),
  GlobalWorkerOptions: { workerSrc: '' },
}));

vi.mock('virtua', () => ({
  Virtualizer: ({ children }: { children: React.ReactNode }) => <div data-testid="vlist">{children}</div>,
}));

function makeHit(id: string, pageNumber: number): SearchHit {
  return {
    id,
    pageNumber,
    snippet: `Snippet for ${id}`,
    rects: [{ x: 50, y: 100, width: 80, height: 20 }],
  };
}

describe('DocumentWorkspace focus and navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAnnotationStore.setState({ annotations: [] });
    useSearchStore.getState().clearSearch();
    useOcrStore.getState().clearOcrFocus();
    usePipingTableStore.setState({ selectedNodeNumber: null, coordinateRows: [] });
    useSessionStore.setState({
      workingBytes: new Uint8Array([1, 2, 3]),
      documentKey: 'search-test-doc',
      revisionStoreId: null,
      originalRevisionId: null,
      activeRevisionId: null,
      pageCount: 5,
      viewState: {
        currentPageId: null,
        currentPage: 1,
        zoom: 100,
        fitMode: 'manual',
        viewMode: 'single',
      },
    });
    useEditorStore.setState({ activeTool: 'select' });

    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      save: vi.fn(),
      restore: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    window.HTMLElement.prototype.scrollTo = vi.fn();
  });

  it('renders SearchFloatingHud and updates active page when activeHitId switches to another page', async () => {
    const hitP1 = makeHit('hit-p1', 1);
    const hitP3 = makeHit('hit-p3', 3);

    useSearchStore.setState({
      query: 'valve',
      hits: [hitP1, hitP3],
      activeHitId: 'hit-p1',
      isOverlayVisible: true,
    });

    render(<DocumentWorkspace />);

    // Wait for document to load
    expect(await screen.findByTestId('search-floating-hud')).toBeInTheDocument();
    expect(screen.getByTestId('search-hud-match-count')).toHaveTextContent('1 of 2');

    // Page 1 is currently active
    expect(useSessionStore.getState().viewState.currentPage).toBe(1);

    // Click next match in the floating HUD
    act(() => {
      fireEvent.click(screen.getByTestId('search-hud-next'));
    });

    // Active hit should now be hit-p3 on page 3
    expect(useSearchStore.getState().activeHitId).toBe('hit-p3');
    expect(useSessionStore.getState().viewState.currentPage).toBe(3);
    expect(screen.getByTestId('search-hud-match-count')).toHaveTextContent('2 of 2');
  });

  it('clicking a search highlight on the canvas sets it as active hit', async () => {
    const hit1 = makeHit('hit-a', 1);
    const hit2 = makeHit('hit-b', 1);

    useSearchStore.setState({
      query: 'pipe',
      hits: [hit1, hit2],
      activeHitId: 'hit-a',
      isOverlayVisible: true,
    });

    render(<DocumentWorkspace />);

    // Inactive highlight for hit-b
    const inactiveHighlights = await screen.findAllByTestId('search-highlight-inactive');
    expect(inactiveHighlights.length).toBeGreaterThanOrEqual(1);

    act(() => {
      fireEvent.click(inactiveHighlights[0]);
    });

    expect(useSearchStore.getState().activeHitId).toBe('hit-b');
  });

  it('keeps the reader on page 4 when an earlier OCR highlight is rekeyed after an edit', async () => {
    const { container } = render(<DocumentWorkspace />);
    const focus = {
      documentFingerprint: 'search-test-doc',
      targetId: 'ocr-word-page-2',
      source: 'search' as const,
      pageIndex: 1,
      bbox: { x: 20, y: 40, width: 35, height: 12 },
    };
    act(() => useOcrStore.getState().focusOcrTarget(focus));
    await screen.findByTestId('ocr-review-focus-target');
    expect(useSessionStore.getState().viewState.currentPage).toBe(2);

    act(() => useSessionStore.getState().setPage(4));
    const selected = useOcrStore.getState().reviewFocus;
    expect(selected).not.toBeNull();
    act(() => {
      useSessionStore.getState().commitMutation({
        bytes: new Uint8Array([4, 5, 6]),
        pageCount: 5,
        documentKey: 'rewritten-ocr-source',
      });
      useOcrStore.setState({ reviewFocus: { ...selected!, documentFingerprint: 'rewritten-ocr-source' } });
    });
    await waitFor(() => expect(container.querySelector('[data-page="4"]')).toBeInTheDocument());
    expect(useSessionStore.getState().viewState.currentPage).toBe(4);

    act(() => useOcrStore.getState().focusOcrTarget({
      ...focus, documentFingerprint: 'rewritten-ocr-source', targetId: 'newly-selected-word',
    }));
    await screen.findByTestId('ocr-review-focus-target');
    expect(useSessionStore.getState().viewState.currentPage).toBe(2);
  });

  it('does not navigate or render a PDF overlay when an engineering node is selected', async () => {
    const { container } = render(<DocumentWorkspace />);
    await waitFor(() => expect(container.querySelector('[data-page="1"]')).toBeInTheDocument());
    act(() => {
      usePipingTableStore.setState({ coordinateRows: [{
        branchName: 'Branch A', nodeNumber: 100, x: 0, y: 0, z: 0,
        pageNumber: 2, annotationId: 'node-100', pdfPoint: { x: 100, y: 160 },
      }] });
      usePipingTableStore.getState().setSelectedNodeNumber(100);
    });
    expect(useSessionStore.getState().viewState.currentPage).toBe(1);
    expect(screen.queryByTestId('cross-probe-node-beacon')).not.toBeInTheDocument();

    act(() => useSessionStore.getState().setPage(4));
    expect(useSessionStore.getState().viewState.currentPage).toBe(4);
    act(() => usePipingTableStore.getState().setSelectedNodeNumber(100));
    expect(useSessionStore.getState().viewState.currentPage).toBe(4);
  });
});
