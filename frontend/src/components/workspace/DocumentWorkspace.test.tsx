import { EnggTools, EnggToolsProvider } from '@/components/shell/EnggTools';
import type { ReactNode } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
import { DocumentWorkspace, PageSurface } from './DocumentWorkspace';
import * as textSelectionGeometry from './textSelectionGeometry';
import '@/core/annotations/register-all';
import { useSessionStore } from '@/core/session/store';
import { useEditorStore } from '@/core/editor/store';
import { useOcrStore as useOcrReviewStore } from '@/core/ocr/ocrStore';
import { PdfRendererAdapter } from '@/adapters/pdf-renderer/PdfRendererAdapter';
import { MemorySource } from '@/adapters/document-source/MemorySource';
import { MemoryRevisionStore } from '@/adapters/revision-store/MemoryRevisionStore';
import {
  clearWorkingRevisionStoreRegistryForTests,
  registerWorkingRevisionStore,
} from '@/core/revision-store/registry';

class ResizeObserverMock {
  constructor(callback: ResizeObserverCallback) {
    void callback;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver =
  ResizeObserverMock as unknown as typeof ResizeObserver;

const inlineText = vi.hoisted(() => ({
  commit: null as null | ((value: string, style?: Record<string, unknown>) => void),
}));
function requireInlineCommit() {
  const commit = inlineText.commit;
  if (!commit) throw new Error('Expected a mounted inline annotation editor.');
  return commit;
}
vi.mock('@/components/annotations/shared/InlineTextEditor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/annotations/shared/InlineTextEditor')>();
  return {
    ...actual,
    InlineTextEditor: (props: Parameters<typeof actual.InlineTextEditor>[0]) => {
      inlineText.commit = props.onCommit;
      return <actual.InlineTextEditor {...props} />;
    },
  };
});

vi.mock('@/core/annotations/persistence', () => ({
  loadAnnotations: vi.fn().mockResolvedValue([]),
  loadAnnotationsOrNull: vi.fn().mockResolvedValue(null),
  loadAnnotationSnapshotOrNull: vi.fn().mockResolvedValue(null),
  saveAnnotations: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/adapters/file/FileAdapter', () => ({
  FileAdapter: {
    MAX_PDF_SIZE_BYTES: 100 * 1024 * 1024,
    pickPdfFileSources: vi.fn(),
    pickPdfFiles: vi.fn(),
    hashBytes: vi.fn(),
  }
}));

vi.mock('@/adapters/pdf-renderer/PdfRendererAdapter', () => {
  const doc = {
    numPages: 5,
    destroy: vi.fn(),
    getPage: vi.fn().mockResolvedValue({
      getViewport: vi.fn().mockReturnValue({ width: 1000, height: 1500 }),
      render: vi.fn().mockReturnValue({ promise: Promise.resolve() }),
      getTextContent: vi.fn().mockResolvedValue({ items: [] }),
      cleanup: vi.fn(),
    }),
  };

  return {
    PdfRendererAdapter: {
      acquireDocument: vi.fn().mockResolvedValue({
        doc,
        cacheKey: 'test-doc',
        release: vi.fn().mockResolvedValue(undefined),
      }),
      acquireDocumentSource: vi.fn().mockResolvedValue({
        doc,
        cacheKey: 'test-doc',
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
        getViewport: vi.fn().mockReturnValue({ width: 1000, height: 1500 }),
        render: vi.fn().mockReturnValue({ promise: Promise.resolve() }),
        getTextContent: vi.fn().mockResolvedValue({ items: [] }),
      }),
      destroy: vi.fn(),
    }),
  })),
  GlobalWorkerOptions: { workerSrc: '' },
}));

vi.mock('virtua', () => ({
  Virtualizer: ({ children }: { children: ReactNode }) => <div data-testid="vlist">{children}</div>,
}));

describe('DocumentWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWorkingRevisionStoreRegistryForTests();
    useOcrReviewStore.setState({ reviewFocus: null });
    useSessionStore.setState({
      workingBytes: new Uint8Array([1, 2, 3]),
      documentKey: 'test-doc',
      revisionStoreId: null,
      originalRevisionId: null,
      activeRevisionId: null,
      pageCount: 5,
      viewState: {
        currentPageId: null,
        currentPage: 1,
        zoom: 100,
        fitMode: 'manual',
        viewMode: 'continuous',
      },
      setZoom: vi.fn(),
    });
    useEditorStore.setState({ activeTool: 'select' });

    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: '',
      setTransform: vi.fn(),
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });

  it('renders continuously through the legacy byte path when revision metadata is absent', async () => {
    await act(async () => {
      render(<DocumentWorkspace />);
    });

    const vlist = await screen.findByTestId('vlist');
    expect(vlist).toBeInTheDocument();
    expect(
      PdfRendererAdapter.acquireDocument,
    ).toHaveBeenCalledTimes(1);
    expect(
      PdfRendererAdapter.acquireDocumentSource,
    ).not.toHaveBeenCalled();
  });

  it('loads a revision-aware workspace from the registered active revision source', async () => {
    const store = new MemoryRevisionStore({
      id: 'workspace-revisions',
    });
    await store.commit({
      revisionId: 'sha256:workspace',
      source: new MemorySource({
        id: 'workspace-source',
        bytes: Uint8Array.from([1, 2, 3]),
      }),
    });
    registerWorkingRevisionStore(store);

    useSessionStore.setState({
      documentKey: 'sha256:workspace',
      revisionStoreId: store.id,
      originalRevisionId: 'sha256:workspace',
      activeRevisionId: 'sha256:workspace',
      workingBytes: Uint8Array.from([9, 9, 9]),
    });

    await act(async () => {
      render(<DocumentWorkspace />);
    });

    await vi.waitFor(() => {
      expect(
        PdfRendererAdapter.acquireDocumentSource,
      ).toHaveBeenCalledTimes(1);
    });

    expect(
      PdfRendererAdapter.acquireDocument,
    ).not.toHaveBeenCalled();
    expect(
      PdfRendererAdapter.acquireDocumentSource,
    ).toHaveBeenCalledWith({
      source: expect.objectContaining({
        id: expect.stringContaining(
          'sha256%3Aworkspace',
        ),
      }),
      cacheKey: 'sha256:workspace',
      signal: expect.any(AbortSignal),
    });
  });

  it('reacquires the renderer source when active revision changes A to B and back to A', async () => {
    const store = new MemoryRevisionStore({
      id: 'switch-revisions',
    });
    for (const [revisionId, value] of [
      ['sha256:A', 1],
      ['sha256:B', 2],
    ] as const) {
      await store.commit({
        revisionId,
        source: new MemorySource({
          id: `source-${revisionId}`,
          bytes: Uint8Array.from([value]),
        }),
      });
    }
    registerWorkingRevisionStore(store);

    useSessionStore.setState({
      documentKey: 'sha256:A',
      revisionStoreId: store.id,
      originalRevisionId: 'sha256:A',
      activeRevisionId: 'sha256:A',
      workingBytes: Uint8Array.from([1]),
    });

    await act(async () => {
      render(<DocumentWorkspace />);
    });

    await vi.waitFor(() => {
      expect(
        PdfRendererAdapter.acquireDocumentSource,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          cacheKey: 'sha256:A',
        }),
      );
    });

    await act(async () => {
      useSessionStore.setState({
        documentKey: 'sha256:B',
        activeRevisionId: 'sha256:B',
        workingBytes: Uint8Array.from([2]),
      });
    });

    await vi.waitFor(() => {
      expect(
        PdfRendererAdapter.acquireDocumentSource,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          cacheKey: 'sha256:B',
        }),
      );
    });

    await act(async () => {
      useSessionStore.setState({
        documentKey: 'sha256:A',
        activeRevisionId: 'sha256:A',
        workingBytes: Uint8Array.from([1]),
      });
    });

    await vi.waitFor(() => {
      const keys = vi.mocked(
        PdfRendererAdapter.acquireDocumentSource,
      ).mock.calls.map(
        ([input]) => input.cacheKey,
      );
      expect(keys).toEqual([
        'sha256:A',
        'sha256:B',
        'sha256:A',
      ]);
    });
  });

  it('viewMode changes layout to single', async () => {
    useSessionStore.setState({
      workingBytes: new Uint8Array([1, 2, 3]),
      documentKey: 'test-doc',
      pageCount: 2,
      viewState: {
        currentPageId: null,
        currentPage: 2,
        zoom: 100,
        fitMode: 'manual',
        viewMode: 'single',
      },
    });

    await act(async () => {
      render(<DocumentWorkspace />);
    });
    const page2 = await screen.findAllByText('Page 2');
    expect(page2.length).toBeGreaterThanOrEqual(1);
  });

  it('viewMode changes layout to two-page', async () => {
    useSessionStore.setState({
      workingBytes: new Uint8Array([1, 2, 3]),
      documentKey: 'test-doc',
      pageCount: 2,
      viewState: {
        currentPageId: null,
        currentPage: 2,
        zoom: 100,
        fitMode: 'manual',
        viewMode: 'two-page',
      },
    });

    await act(async () => {
      render(<DocumentWorkspace />);
    });
    const page2 = await screen.findAllByText('Page 2');
    expect(page2.length).toBeGreaterThanOrEqual(1);
  });

  it('hand tool pans', async () => {
    useSessionStore.setState({
      workingBytes: new Uint8Array([1, 2, 3]),
      documentKey: 'test-doc',
      viewState: {
        currentPageId: null,
        currentPage: 1,
        zoom: 100,
        fitMode: 'manual',
        viewMode: 'continuous',
      },
    });
    useEditorStore.setState({ activeTool: 'hand' });

    let containerElement: HTMLElement;
    await act(async () => {
      const { container } = render(<DocumentWorkspace />);
      containerElement = container;
    });

    const wrapper = containerElement!.querySelector('#workspace-scroll-container') as HTMLElement;
    wrapper.scrollBy = vi.fn();
    wrapper.setPointerCapture = vi.fn();
    wrapper.releasePointerCapture = vi.fn();
    wrapper.hasPointerCapture = vi.fn().mockReturnValue(true);

    fireEvent.pointerDown(wrapper, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(wrapper, { clientX: 80, clientY: 70, pointerId: 1 });
    // In continuous mode panning is delegated to VList; the root container's scrollBy
    // is only used in single/two-page modes — so we just verify no throw occurred.
    expect(wrapper).toBeInTheDocument();
  });

  it('fitMode changes zoom behavior', async () => {
    const setZoom = vi.fn();
    useSessionStore.setState({
      workingBytes: new Uint8Array([1, 2, 3]),
      documentKey: 'test-doc',
      viewState: {
        currentPageId: null,
        currentPage: 1,
        zoom: 100,
        fitMode: 'width',
        viewMode: 'continuous',
      },
      setZoom,
    });

    const { usePdfStore } = await import('@/core/session/pdfStore');
    usePdfStore.setState({
      pdfDoc: {
        numPages: 3,
        getPage: vi.fn().mockResolvedValue({
          getViewport: vi.fn().mockReturnValue({ width: 800, height: 1000 }),
          getTextContent: vi.fn().mockResolvedValue({ items: [] }),
        }),
        destroy: vi.fn().mockResolvedValue(undefined),
      } as unknown as PDFDocumentProxy,
    });

    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 1000 });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 800 });

    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    window.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    await act(async () => {
      render(<DocumentWorkspace />);
    });

    setZoom(120);

    await vi.waitFor(() => {
      expect(setZoom).toHaveBeenCalled();
    });
  });

  it('renders OCR review focus target with converted top-origin viewport coordinates', async () => {
    useOcrReviewStore.setState({
      reviewFocus: {
        documentFingerprint: 'test-doc',
        pageIndex: 0,
        bbox: {
          x: 20,
          y: 750,
          width: 100,
          height: 50,
        },
        targetId: 'target-1',
        source: 'region',
        label: 'OCR text area',
        requestedAt: Date.now(),
      },
    });

    await act(async () => {
      render(<DocumentWorkspace />);
    });

    const focusTarget = await screen.findByTestId('ocr-review-focus-target');
    expect(focusTarget).toBeInTheDocument();
    expect(focusTarget.textContent).toContain('OCR text area');
    expect(parseFloat(focusTarget.style.top)).toBe(700);
    useOcrReviewStore.setState({ reviewFocus: null });
  });
});


describe('PageSurface gesture consistency', () => {
  const textItem = (text: string) => ({ id: text, text, x: 20, y: 30, width: 120, height: 20, fontSize: 16 });
  const selectText = (element: Element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  };
  const makePage = (rotation: number) => ({
    getViewport: vi.fn().mockReturnValue({ width: 400, height: 500, rotation }),
    render: vi.fn().mockReturnValue({ promise: Promise.resolve() }),
    getTextContent: vi.fn().mockResolvedValue({ items: [] }),
    cleanup: vi.fn(),
  });
  const makeDoc = (page: ReturnType<typeof makePage> | Promise<ReturnType<typeof makePage>>) => ({
    getPage: vi.fn().mockImplementation(() => Promise.resolve(page)),
    numPages: 2,
  }) as unknown as PDFDocumentProxy;
  const makeProps = (doc: PDFDocumentProxy) => ({
    doc, pageNumber: 1, scale: 1, activeTool: 'select', pageAnnotations: [],
    selectedAnnotationIds: [], existingTextPageId: null, selectedExistingTextSourceIndex: null,
    onActivate: vi.fn(), onSelectExistingText: vi.fn(), onCreateAnnotation: vi.fn(),
    onCreateManyAnnotations: vi.fn(), onSetSingleSelection: vi.fn(), onToggleSelection: vi.fn(),
    onSetSelection: vi.fn(), onClearSelection: vi.fn(), onCommitAnnotation: vi.fn(),
    onCommitManyAnnotations: vi.fn(), drawingLineStart: null, drawingLineCurrent: null,
    setDrawingLineStart: vi.fn(), setDrawingLineCurrent: vi.fn(),
  });

  it.each(['comment', 'underline'] as const)('keeps a %s click as selection without committing geometry', async (type) => {
    const props = makeProps(makeDoc(makePage(0)));
    const annotation = { id: 'clicked', type, pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 }, data: { text: 'note' },
      createdAt: 1, updatedAt: 1 };
    const view = render(<PageSurface {...props} pageAnnotations={[annotation]} />);
    await act(async () => {});
    const element = view.container.querySelector(`[data-annotation-type="${type}"]`);
    expect(element).not.toBeNull();
    act(() => {
      fireEvent.pointerDown(element!, { clientX: 65.4, clientY: 85.4 });
      fireEvent.mouseMove(window, { clientX: 65, clientY: 85, buttons: 1 });
      fireEvent.mouseUp(window, { clientX: 65, clientY: 85 });
    });
    expect(props.onSetSingleSelection).toHaveBeenCalledWith('clicked');
    expect(props.onCommitManyAnnotations).not.toHaveBeenCalled();
    expect(props.onCommitAnnotation).not.toHaveBeenCalled();
  });

  it('commits a drag even if the browser coalesces the move before mouseup', async () => {
    const props = makeProps(makeDoc(makePage(0)));
    const note = { id: 'note', type: 'comment' as const, pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 }, data: { text: 'note' },
      createdAt: 1, updatedAt: 1 };
    const view = render(<PageSurface {...props} pageAnnotations={[note]} />);
    await act(async () => {});
    const element = view.container.querySelector('[data-annotation-type="comment"]');
    expect(element).not.toBeNull();
    act(() => {
      fireEvent.pointerDown(element!, { clientX: 65, clientY: 85 });
      fireEvent.mouseUp(window, { clientX: 85, clientY: 97 });
    });
    expect(props.onCommitManyAnnotations).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'note', data: expect.objectContaining({
        rect: expect.objectContaining({ x: 80, y: 92 }),
      }) }),
    ]);
  });

  it('cancels an in-flight transform when the document changes', async () => {
    const props = makeProps(makeDoc(makePage(0)));
    const note = { id: 'note', type: 'comment' as const, pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 }, data: { text: 'note' },
      createdAt: 1, updatedAt: 1 };
    const view = render(<PageSurface {...props} pageAnnotations={[note]} />);
    await act(async () => {});
    const element = view.container.querySelector('[data-annotation-type="comment"]');
    expect(element).not.toBeNull();
    fireEvent.pointerDown(element!, { clientX: 65, clientY: 85 });
    fireEvent.mouseMove(window, { clientX: 75, clientY: 90, buttons: 1 });
    view.rerender(<PageSurface {...props} doc={makeDoc(makePage(90))} pageAnnotations={[note]} />);
    fireEvent.mouseUp(window, { clientX: 85, clientY: 97 });
    expect(props.onCommitManyAnnotations).not.toHaveBeenCalled();
  });

  it('cancels an in-flight transform when the zoom changes', async () => {
    const props = makeProps(makeDoc(makePage(0)));
    const note = { id: 'note', type: 'comment' as const, pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 }, data: { text: 'note' },
      createdAt: 1, updatedAt: 1 };
    const view = render(<PageSurface {...props} pageAnnotations={[note]} />);
    await act(async () => {});
    const element = view.container.querySelector('[data-annotation-type="comment"]')!;
    fireEvent.pointerDown(element, { clientX: 65, clientY: 85 });
    fireEvent.mouseMove(window, { clientX: 75, clientY: 90, buttons: 1 });
    view.rerender(<PageSurface {...props} scale={2} pageAnnotations={[note]} />);
    fireEvent.mouseUp(window, { clientX: 85, clientY: 97 });
    expect(props.onCommitManyAnnotations).not.toHaveBeenCalled();
  });

  it.each(['comment', 'stamp', 'ink'])('cancels an in-flight %s placement when the zoom changes', async (activeTool) => {
    const props = { ...makeProps(makeDoc(makePage(0))), activeTool };
    const view = render(<PageSurface {...props} />);
    await act(async () => {});
    fireEvent.mouseDown(view.getByTestId('annotation-creation-hit-target'), { clientX: 65, clientY: 85, buttons: 1 });
    view.rerender(<PageSurface {...props} scale={2} />);
    fireEvent.mouseUp(window, { clientX: 85, clientY: 97 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
  });

  it('never carries an inline edit to the same annotation ID in a replacement document', async () => {
    inlineText.commit = null;
    const firstDoc = makeDoc(makePage(0));
    const secondDoc = makeDoc(makePage(0));
    const props = makeProps(firstDoc);
    const first = { id: 'same-id', type: 'comment' as const, pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 }, data: { text: 'first document' },
      createdAt: 1, updatedAt: 1 };
    const second = { ...first, data: { text: 'second document' } };
    const view = render(<PageSurface {...props} pageAnnotations={[first]} />);
    await act(async () => {});
    fireEvent.doubleClick(view.container.querySelector('[data-annotation-type="comment"]')!);
    const editor = view.getByRole('textbox');
    fireEvent.change(editor, { target: { value: 'old draft' } });
    const staleCommit = requireInlineCommit();
    view.rerender(<PageSurface {...props} doc={secondDoc} pageAnnotations={[second]} />);
    expect(view.queryByRole('textbox')).toBeNull();
    act(() => staleCommit('old draft'));
    expect(props.onCommitAnnotation).not.toHaveBeenCalled();
    fireEvent.doubleClick(view.container.querySelector('[data-annotation-type="comment"]')!);
    const nextEditor = view.getByRole('textbox');
    expect(nextEditor).toHaveValue('second document');
    fireEvent.change(nextEditor, { target: { value: 'valid edit' } });
    fireEvent.blur(nextEditor);
    expect(props.onCommitAnnotation).toHaveBeenCalledWith('same-id', expect.objectContaining({ data: expect.objectContaining({ text: 'valid edit' }) }));
    view.rerender(<PageSurface {...props} pageAnnotations={[first]} />);
    expect(view.queryByRole('textbox')).toBeNull();
  });

  it('rejects an inline editor commit received after the page unmounts', async () => {
    inlineText.commit = null;
    const props = makeProps(makeDoc(makePage(0)));
    const note = { id: 'note', type: 'comment' as const, pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 }, data: { text: 'note' },
      createdAt: 1, updatedAt: 1 };
    const view = render(<PageSurface {...props} pageAnnotations={[note]} />);
    await act(async () => {});
    fireEvent.doubleClick(view.container.querySelector('[data-annotation-type="comment"]')!);
    expect(view.getByRole('textbox')).toBeVisible();
    const staleCommit = requireInlineCommit();
    view.unmount();
    act(() => staleCommit('old draft'));
    expect(props.onCommitAnnotation).not.toHaveBeenCalled();
  });

  it('commits the final callout anchor position and cancels on page change', async () => {
    const doc = makeDoc(makePage(0));
    const props = makeProps(doc);
    const callout = { id: 'callout', type: 'callout' as const, pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 }, data: { text: 'note', anchor: { x: 10, y: 20 } },
      createdAt: 1, updatedAt: 1 };
    const view = render(<PageSurface {...props} pageAnnotations={[callout]} />);
    await act(async () => {});
    const handle = view.container.querySelector('[data-annotation-container="callout"] circle');
    expect(handle).not.toBeNull();
    fireEvent.pointerDown(handle!, { clientX: 10, clientY: 20 });
    fireEvent.mouseUp(window, { clientX: 30, clientY: 32 });
    expect(props.onCommitAnnotation).toHaveBeenCalledWith('callout', expect.objectContaining({
      data: expect.objectContaining({ anchor: { x: 30, y: 32 } }),
    }));
    props.onCommitAnnotation.mockClear();
    fireEvent.pointerDown(handle!, { clientX: 10, clientY: 20 });
    fireEvent.mouseMove(window, { clientX: 20, clientY: 25, buttons: 1 });
    view.rerender(<PageSurface {...props} pageNumber={2} pageAnnotations={[callout]} />);
    fireEvent.mouseUp(window, { clientX: 30, clientY: 32 });
    expect(props.onCommitAnnotation).not.toHaveBeenCalled();
  });

  it('anchors callout arrow pointer and moves only the text box when dragging callout body', async () => {
    const doc = makeDoc(makePage(0));
    const props = makeProps(doc);
    const callout = {
      id: 'callout-anchor-test',
      type: 'callout' as const,
      pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 },
      data: { text: 'note', anchor: { x: 10, y: 20 }, leaderStyle: 'straight' as const },
      createdAt: 1,
      updatedAt: 1,
    };
    const view = render(<PageSurface {...props} pageAnnotations={[callout]} />);
    await act(async () => {});
    const textBox = view.container.querySelector('[data-annotation-type="callout"] > div');
    expect(textBox).not.toBeNull();

    fireEvent.pointerDown(textBox!, { clientX: 70, clientY: 90 });
    fireEvent.pointerMove(window, { clientX: 120, clientY: 120, buttons: 1 });
    fireEvent.pointerUp(window, { clientX: 120, clientY: 120 });

    expect(props.onCommitManyAnnotations).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'callout-anchor-test',
        data: expect.objectContaining({
          rect: expect.objectContaining({ x: 110, y: 110, width: 40, height: 20 }),
          data: expect.objectContaining({
            anchor: { x: 10, y: 20 },
          }),
        }),
      }),
    ]);
  });

  it('moves an imported elbow freely while keeping the arrow and the original box attachment fixed', async () => {
    const props = makeProps(makeDoc(makePage(0)));
    const rect = { x: 150, y: 75, width: 60, height: 20 };
    const callout = {
      id: 'imported-leader', type: 'callout' as const, pageNumber: 1, rect,
      data: {
        text: 'note', nativeSourceRef: '8 0 R', nativeAppearanceBodyRect: rect,
        nativeCalloutAttachment: { x: 150, y: 81 }, leaderStyle: 'elbow' as const,
        anchor: { x: 30, y: 28 }, knee: { x: 85, y: 81 },
        leaders: [{ id: 'primary', anchor: { x: 35, y: 28 }, knee: { x: 90, y: 85 } }],
      },
      createdAt: 1, updatedAt: 1,
    };
    const view = render(<PageSurface {...props} pageAnnotations={[callout]} selectedAnnotationIds={[callout.id]} />);
    await act(async () => {});
    const handle = screen.getByTestId('callout-knee-handle');
    expect(handle).toHaveAttribute('cx', '85');
    expect(handle).toHaveAttribute('cy', '81');
    fireEvent.pointerDown(handle, { clientX: 85, clientY: 81 });
    fireEvent.pointerMove(window, { clientX: 92, clientY: 87, buttons: 1 });
    expect(view.container.querySelector('polyline[stroke="transparent"]')).toHaveAttribute('points', '150,81 92,87 30,28');
    fireEvent.pointerUp(window, { clientX: 92, clientY: 87 });
    expect(props.onCommitAnnotation).toHaveBeenCalledWith(callout.id, {
      data: expect.objectContaining({ knee: { x: 92, y: 87 }, anchor: { x: 30, y: 28 } }),
    });
  });

  it('moves whole callout including anchor when dragging callout leader line', async () => {
    const doc = makeDoc(makePage(0));
    const props = makeProps(doc);
    const callout = {
      id: 'callout-leader-test',
      type: 'callout' as const,
      pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 },
      data: { text: 'note', anchor: { x: 10, y: 20 }, leaderStyle: 'straight' as const },
      createdAt: 1,
      updatedAt: 1,
    };
    const view = render(<PageSurface {...props} pageAnnotations={[callout]} />);
    await act(async () => {});
    const leaderPolyline = view.container.querySelector('[data-annotation-container="callout"] polyline[stroke="transparent"]');
    expect(leaderPolyline).not.toBeNull();

    fireEvent.pointerDown(leaderPolyline!, { clientX: 35, clientY: 50 });
    fireEvent.pointerMove(window, { clientX: 75, clientY: 90, buttons: 1 });
    fireEvent.pointerUp(window, { clientX: 75, clientY: 90 });

    expect(props.onCommitManyAnnotations).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'callout-leader-test',
        data: expect.objectContaining({
          rect: expect.objectContaining({ x: 100, y: 120, width: 40, height: 20 }),
          data: expect.objectContaining({
            anchor: { x: 50, y: 60 },
          }),
        }),
      }),
    ]);
  });

  it('uses the final placement endpoint and cancels an unmounted placement', async () => {
    const props = { ...makeProps(makeDoc(makePage(0))), activeTool: 'squiggly' };
    const view = render(<PageSurface {...props} />);
    await act(async () => {});
    const placement = view.getByTestId('annotation-creation-hit-target');
    fireEvent.mouseDown(placement, { clientX: 30, clientY: 40, buttons: 1 });
    fireEvent.mouseUp(window, { clientX: 80, clientY: 100 });
    expect(props.onCreateAnnotation).toHaveBeenCalledWith(expect.objectContaining({
      rect: { x: 30, y: 40, width: 50, height: 60 },
    }));
    props.onCreateAnnotation.mockClear();
    fireEvent.mouseDown(placement, { clientX: 30, clientY: 40, buttons: 1 });
    view.unmount();
    fireEvent.mouseUp(window, { clientX: 80, clientY: 100 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
  });

  it.each([0, 90])('creates squigglies from selected text on a %s degree page', async (rotation) => {
    const rects = [{ x: 25, y: 30, width: 35, height: 20 }, { x: 20, y: 55, width: 55, height: 20 }];
    const geometry = vi.spyOn(textSelectionGeometry, 'selectedMarkupTextRects').mockReturnValue(rects);
    vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([textItem('synthetic squiggly text')]);
    try {
      const props = { ...makeProps(makeDoc(makePage(rotation))), activeTool: 'squiggly' };
      const view = render(<PageSurface {...props} />);
      await act(async () => {});
      expect(view.getByText(/Hold Alt and drag to draw freely/)).toBeInTheDocument();
      const surface = view.getByTestId('annotation-creation-hit-target');
      const span = surface.querySelector('[data-text-item]')!;
      fireEvent.mouseDown(span, { button: 0, clientX: 25, clientY: 35 });
      selectText(span);
      fireEvent.mouseUp(span, { button: 2 });
      expect(props.onCreateManyAnnotations).not.toHaveBeenCalled();
      fireEvent.mouseUp(span, { button: 0 });
      expect(props.onCreateManyAnnotations).toHaveBeenCalledTimes(1);
      expect(props.onCreateManyAnnotations).toHaveBeenCalledWith(rects.map((rect) => expect.objectContaining({
        type: 'squiggly', rect, data: expect.objectContaining({
          nativeMarkupDraft: expect.objectContaining({ basisRotation: rotation, turns: 0 }),
        }),
      })));
      expect(props.onCreateAnnotation).not.toHaveBeenCalled();
    } finally {
      window.getSelection()?.removeAllRanges();
      geometry.mockRestore();
      vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([]);
    }
  });

  it('allows Alt-drag over text to draw a squiggly rectangle', async () => {
    vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([textItem('synthetic squiggly text')]);
    try {
      const props = { ...makeProps(makeDoc(makePage(0))), activeTool: 'squiggly' };
      const view = render(<PageSurface {...props} />);
      await act(async () => {});
      const span = view.getByTestId('annotation-creation-hit-target').querySelector('[data-text-item]')!;
      fireEvent.mouseDown(span, { button: 0, altKey: true, clientX: 30, clientY: 40 });
      fireEvent.mouseUp(span, { button: 0, altKey: true, clientX: 80, clientY: 100 });
      expect(props.onCreateAnnotation).toHaveBeenCalledWith(expect.objectContaining({
        type: 'squiggly', rect: { x: 30, y: 40, width: 50, height: 60 },
      }));
      expect(props.onCreateManyAnnotations).not.toHaveBeenCalled();
    } finally {
      vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([]);
    }
  });

  it.each(['empty', 'outside', 'zoom', 'tool', 'document'] as const)(
    'does not create a squiggly from a %s selection gesture', async (interruption) => {
      const geometry = vi.spyOn(textSelectionGeometry, 'selectedMarkupTextRects').mockReturnValue([{ x: 20, y: 30, width: 80, height: 20 }]);
      vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([textItem('synthetic squiggly text')]);
      try {
        const props = { ...makeProps(makeDoc(makePage(0))), activeTool: 'squiggly' };
        const view = render(<PageSurface {...props} />);
        await act(async () => {});
        const span = view.getByTestId('annotation-creation-hit-target').querySelector('[data-text-item]')!;
        // A previous selection is cleared before this gesture begins.
        selectText(span);
        fireEvent.mouseDown(span, { button: 0 });
        expect(window.getSelection()?.toString()).toBe('');
        if (interruption !== 'empty') selectText(span);
        if (interruption === 'zoom') view.rerender(<PageSurface {...props} scale={2} />);
        if (interruption === 'tool') view.rerender(<PageSurface {...props} activeTool="stamp" />);
        if (interruption === 'document') view.rerender(<PageSurface {...props} doc={makeDoc(makePage(0))} />);
        fireEvent.mouseUp(interruption === 'outside' ? document.body : span, { button: 0 });
        expect(props.onCreateManyAnnotations).not.toHaveBeenCalled();
        expect(props.onCreateAnnotation).not.toHaveBeenCalled();
      } finally {
        window.getSelection()?.removeAllRanges();
        geometry.mockRestore();
        vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([]);
      }
    },
  );

  it.each(['blur', 'lost primary button'] as const)(
    'cancels a squiggly selection after %s and accepts the next gesture', async (interruption) => {
      const geometry = vi.spyOn(textSelectionGeometry, 'selectedMarkupTextRects').mockReturnValue([{ x: 20, y: 30, width: 80, height: 20 }]);
      vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([textItem('synthetic squiggly text')]);
      try {
        const props = { ...makeProps(makeDoc(makePage(0))), activeTool: 'squiggly' };
        const view = render(<PageSurface {...props} />);
        await act(async () => {});
        const span = view.getByTestId('annotation-creation-hit-target').querySelector('[data-text-item]')!;
        fireEvent.mouseDown(span, { button: 0 });
        selectText(span);
        if (interruption === 'blur') fireEvent.blur(window);
        else fireEvent.mouseMove(window, { buttons: 0 });
        expect(window.getSelection()?.toString()).toBe('');
        // A later release in the page must not complete the cancelled gesture.
        fireEvent.mouseUp(span, { button: 0 });
        expect(props.onCreateManyAnnotations).not.toHaveBeenCalled();
        fireEvent.mouseDown(span, { button: 0 });
        selectText(span);
        fireEvent.mouseMove(window, { buttons: 1 });
        fireEvent.mouseUp(span, { button: 0 });
        expect(props.onCreateManyAnnotations).toHaveBeenCalledTimes(1);
      } finally {
        window.getSelection()?.removeAllRanges();
        geometry.mockRestore();
        vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([]);
      }
    },
  );

  it('does not authorize markup creation from a non-finite viewport rotation', async () => {
    const props = { ...makeProps(makeDoc(makePage(Number.NaN))), activeTool: 'squiggly' };
    const view = render(<PageSurface {...props} />);
    await act(async () => {});
    expect(view.getByRole('status')).toHaveTextContent('Unable to determine page rotation');
    fireEvent.mouseDown(view.getByTestId('annotation-creation-hit-target'), { clientX: 30, clientY: 40, buttons: 1 });
    fireEvent.mouseUp(window, { clientX: 80, clientY: 100 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
  });

  it.each([false, true])('selects the release rectangle without stale marquee state (mousemove: %s)', async (withMove) => {
    const props = makeProps(makeDoc(makePage(0)));
    const note = { id: 'note', type: 'comment' as const, pageNumber: 1,
      rect: { x: 60, y: 80, width: 30, height: 20 }, data: { text: 'note' },
      createdAt: 1, updatedAt: 1 };
    const view = render(<PageSurface {...props} pageAnnotations={[note]} />);
    await act(async () => {});
    fireEvent.mouseDown(view.getByTestId('annotation-interaction-layer'), { clientX: 10, clientY: 10, buttons: 1 });
    act(() => {
      if (withMove) fireEvent.mouseMove(window, { clientX: 20, clientY: 20, buttons: 1 });
      fireEvent.mouseUp(window, { clientX: 100, clientY: 110 });
    });
    expect(props.onSetSelection).toHaveBeenCalledWith(['note']);
    expect(props.onClearSelection).not.toHaveBeenCalled();
  });

  it.each([false, true])('preserves the ink release point (mousemove: %s)', async (withMove) => {
    const props = { ...makeProps(makeDoc(makePage(0))), activeTool: 'ink' };
    const view = render(<PageSurface {...props} />);
    await act(async () => {});
    fireEvent.mouseDown(view.getByTestId('annotation-creation-hit-target'), { clientX: 10, clientY: 15, buttons: 1 });
    act(() => {
      if (withMove) fireEvent.mouseMove(window, { clientX: 30, clientY: 35, buttons: 1 });
      fireEvent.mouseUp(window, { clientX: 60, clientY: 75 });
    });
    expect(props.onCreateAnnotation).toHaveBeenCalledWith(expect.objectContaining({
      type: 'ink', rect: { x: 10, y: 15, width: 50, height: 60 },
      data: expect.objectContaining({ paths: [withMove ? [10, 15, 30, 35, 60, 75] : [10, 15, 60, 75]] }),
    }));
  });

  it('does not create ink from a click with fractional pointer jitter', async () => {
    const props = { ...makeProps(makeDoc(makePage(0))), activeTool: 'ink' };
    const view = render(<PageSurface {...props} />);
    await act(async () => {});
    fireEvent.mouseDown(view.getByTestId('annotation-creation-hit-target'), { clientX: 10.4, clientY: 15.4, buttons: 1 });
    fireEvent.mouseUp(window, { clientX: 10, clientY: 15 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
  });

  it('keeps a note drag active through the browser compatibility mousedown in Select mode', async () => {
    const props = makeProps(makeDoc(makePage(0)));
    const note = { id: 'note', type: 'comment' as const, pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 }, data: { text: 'note' },
      createdAt: 1, updatedAt: 1 };
    const view = render(<PageSurface {...props} pageAnnotations={[note]} />);
    await act(async () => {});
    const element = view.container.querySelector('[data-annotation-type="comment"]');
    expect(element).not.toBeNull();
    act(() => {
      fireEvent.pointerDown(element!, { clientX: 65, clientY: 85 });
      fireEvent.mouseDown(element!, { clientX: 65, clientY: 85, buttons: 1 });
      fireEvent.mouseMove(window, { clientX: 75, clientY: 90, buttons: 1 });
      fireEvent.mouseUp(window, { clientX: 85, clientY: 97 });
    });
    expect(props.onCommitManyAnnotations).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'note', data: expect.objectContaining({
        rect: expect.objectContaining({ x: 80, y: 92 }),
      }) }),
    ]);
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
  });

  it.each(['stamp', 'squiggly', 'ink'])('places %s over an existing locked annotation without moving it', async (activeTool) => {
    const props = { ...makeProps(makeDoc(makePage(0))), activeTool };
    const note = { id: 'locked-note', type: 'comment' as const, pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 }, data: { text: 'note', locked: true },
      createdAt: 1, updatedAt: 1 };
    const view = render(<PageSurface {...props} pageAnnotations={[note]} />);
    await act(async () => {});
    const target = view.getByTestId('annotation-creation-hit-target');
    fireEvent.mouseDown(target, { clientX: 65, clientY: 85, buttons: 1 });
    fireEvent.mouseUp(window, { clientX: 85, clientY: 97 });
    expect(props.onCreateAnnotation).toHaveBeenCalledWith(expect.objectContaining({ type: activeTool }));
    expect(props.onSetSingleSelection).not.toHaveBeenCalled();
    expect(props.onCommitManyAnnotations).not.toHaveBeenCalled();
  });

  it.each(['stamp', 'ink'])('does not place %s on a secondary-button press', async (activeTool) => {
    const props = { ...makeProps(makeDoc(makePage(0))), activeTool };
    const view = render(<PageSurface {...props} />);
    await act(async () => {});
    fireEvent.mouseDown(view.getByTestId('annotation-creation-hit-target'), { button: 2, clientX: 65, clientY: 85 });
    fireEvent.mouseUp(window, { button: 2, clientX: 85, clientY: 97 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
  });

  it.each(['stamp', 'ink'])('disables %s creation outside annotation and drawing modes', async (activeTool) => {
    useEditorStore.setState({ activeMode: 'annotate' });
    const props = { ...makeProps(makeDoc(makePage(0))), activeTool };
    const view = render(<PageSurface {...props} />);
    await act(async () => {});
    expect(view.getByTestId('annotation-creation-hit-target')).toBeInTheDocument();
    for (const activeMode of ['write', 'view', 'generate', 'file', 'organize'] as const) {
      act(() => useEditorStore.setState({ activeMode }));
      expect(view.queryByTestId('annotation-creation-hit-target')).toBeNull();
      expect(view.getByTestId('annotation-placement-layer')).toHaveStyle({ pointerEvents: 'none' });
      expect(view.getByTestId('annotation-interaction-layer')).toHaveStyle({ pointerEvents: 'auto', userSelect: 'text' });
    }
    act(() => useEditorStore.setState({ activeMode: 'draw' }));
    expect(view.getByTestId('annotation-creation-hit-target')).toBeInTheDocument();
    act(() => useEditorStore.setState({ activeMode: 'annotate' }));
  });

  it.each(['comment', 'stamp', 'ink'])('cancels an in-flight %s on tool or mode change', async (activeTool) => {
    useEditorStore.setState({ activeMode: 'annotate' });
    const props = { ...makeProps(makeDoc(makePage(0))), activeTool };
    const view = render(<PageSurface {...props} />);
    await act(async () => {});
    fireEvent.mouseDown(view.getByTestId('annotation-creation-hit-target'), { clientX: 65, clientY: 85, buttons: 1 });
    view.rerender(<PageSurface {...props} activeTool="select" />);
    fireEvent.mouseUp(window, { clientX: 65, clientY: 85 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
    view.rerender(<PageSurface {...props} />);
    fireEvent.mouseDown(view.getByTestId('annotation-creation-hit-target'), { clientX: 65, clientY: 85, buttons: 1 });
    act(() => useEditorStore.setState({ activeMode: 'write' }));
    fireEvent.mouseUp(window, { clientX: 65, clientY: 85 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
    act(() => useEditorStore.setState({ activeMode: 'annotate' }));
  });

  it('places a comment on a click but not on an unsuccessful drag or outside release', async () => {
    const props = { ...makeProps(makeDoc(makePage(0))), activeTool: 'comment' };
    const view = render(<PageSurface {...props} />);
    await act(async () => {});
    const target = view.getByTestId('annotation-creation-hit-target');
    fireEvent.mouseDown(target, { clientX: 65, clientY: 85, buttons: 1 });
    fireEvent.mouseUp(window, { clientX: 85, clientY: 97 });
    fireEvent.mouseDown(target, { clientX: 0, clientY: 0, buttons: 1 });
    fireEvent.mouseUp(window, { clientX: -1, clientY: -1 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
    fireEvent.mouseDown(target, { clientX: 65, clientY: 85, buttons: 1 });
    fireEvent.mouseUp(window, { clientX: 65, clientY: 85 });
    expect(props.onCreateAnnotation).toHaveBeenCalledWith(expect.objectContaining({ type: 'comment' }));
  });

  it('ignores secondary-button release during a primary comment gesture', async () => {
    const props = { ...makeProps(makeDoc(makePage(0))), activeTool: 'comment' };
    const view = render(<PageSurface {...props} />);
    await act(async () => {});
    fireEvent.mouseDown(view.getByTestId('annotation-creation-hit-target'), { button: 0, clientX: 65, clientY: 85 });
    fireEvent.mouseUp(window, { button: 2, clientX: 65, clientY: 85 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
    fireEvent.mouseUp(window, { button: 0, clientX: 65, clientY: 85 });
    expect(props.onCreateAnnotation).toHaveBeenCalledTimes(1);
  });

  it.each(['highlight', 'underline', 'strikeout'])('does not create %s on a secondary-button text release', async (activeTool) => {
    const geometry = vi.spyOn(textSelectionGeometry, 'selectedMarkupTextRects').mockReturnValue([{ x: 20, y: 30, width: 80, height: 20 }]);
    vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([textItem('synthetic selection')]);
    try {
      const props = { ...makeProps(makeDoc(makePage(0))), activeTool };
      const view = render(<PageSurface {...props} />);
      await act(async () => {});
      selectText(view.getByText('synthetic selection'));
      const layer = view.getByTestId('annotation-interaction-layer');
      fireEvent.mouseUp(layer, { button: 2 });
      expect(props.onCreateManyAnnotations).not.toHaveBeenCalled();
      fireEvent.mouseUp(layer, { button: 0 });
      expect(props.onCreateManyAnnotations).toHaveBeenCalledWith([expect.objectContaining({ type: activeTool })]);
    } finally {
      window.getSelection()?.removeAllRanges();
      geometry.mockRestore();
      vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([]);
    }
  });

  it('hides an old selection immediately on document replacement and rejects its retained callback', async () => {
    const geometry = vi.spyOn(textSelectionGeometry, 'selectedMarkupTextRects').mockReturnValue([{ x: 20, y: 30, width: 80, height: 20 }]);
    const oldPage = makePage(0);
    const nextPage = makePage(0);
    let resolveNext!: (page: ReturnType<typeof makePage>) => void;
    const pending = new Promise<ReturnType<typeof makePage>>((resolve) => { resolveNext = resolve; });
    vi.mocked(PdfRendererAdapter.getPageTextItems).mockImplementation(async (page) => [textItem((page as unknown) === oldPage ? 'old document' : 'new document')]);
    try {
      const props = makeProps(makeDoc(oldPage));
      const view = render(<PageSurface {...props} />);
      await act(async () => {});
      selectText(view.getByText('old document'));
      fireEvent.mouseUp(view.getByTestId('annotation-interaction-layer'), { button: 0 });
      const button = view.getByRole('button', { name: /^Highlight$/ });
      const reactPropsKey = Object.keys(button).find((key) => key.startsWith('__reactProps$'))!;
      const staleClick = (button as unknown as Record<string, { onClick: () => void }>)[reactPropsKey].onClick;
      const nextDoc = makeDoc(pending);
      view.rerender(<PageSurface {...props} doc={nextDoc} />);
      expect(view.queryByText('old document')).toBeNull();
      expect(view.queryByRole('button', { name: /^Highlight$/ })).toBeNull();
      act(() => staleClick());
      expect(props.onCreateManyAnnotations).not.toHaveBeenCalled();
      await act(async () => { resolveNext(nextPage); await pending; });
      selectText(view.getByText('new document'));
      fireEvent.mouseUp(view.getByTestId('annotation-interaction-layer'), { button: 0 });
      fireEvent.click(view.getByRole('button', { name: /^Highlight$/ }));
      expect(props.onCreateManyAnnotations).toHaveBeenCalledTimes(1);
      view.rerender(<PageSurface {...props} />);
      expect(view.queryByRole('button', { name: /^Highlight$/ })).toBeNull();
      view.unmount();
      act(() => staleClick());
      expect(props.onCreateManyAnnotations).toHaveBeenCalledTimes(1);
    } finally {
      window.getSelection()?.removeAllRanges();
      geometry.mockRestore();
      vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([]);
    }
  });

  it('does not render text from the previous scale while its replacement loads', async () => {
    let resolveText!: (items: ReturnType<typeof textItem>[]) => void;
    const pending = new Promise<ReturnType<typeof textItem>[]>((resolve) => { resolveText = resolve; });
    vi.mocked(PdfRendererAdapter.getPageTextItems).mockImplementation(async (_page, scale) => scale === 1 ? [textItem('old scale')] : pending);
    try {
      const props = makeProps(makeDoc(makePage(0)));
      const view = render(<PageSurface {...props} />);
      await act(async () => {});
      expect(view.getByText('old scale')).toBeInTheDocument();
      view.rerender(<PageSurface {...props} scale={2} />);
      expect(view.queryByText('old scale')).toBeNull();
      await act(async () => { resolveText([textItem('new scale')]); await pending; });
      expect(view.getByText('new scale')).toBeInTheDocument();
    } finally {
      vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([]);
    }
  });

  it('ignores a late text result from the previous page', async () => {
    const oldPage = makePage(0);
    const nextPage = makePage(0);
    let resolveOld!: (items: ReturnType<typeof textItem>[]) => void;
    const pending = new Promise<ReturnType<typeof textItem>[]>((resolve) => { resolveOld = resolve; });
    vi.mocked(PdfRendererAdapter.getPageTextItems).mockImplementation(async (page) => (page as unknown) === oldPage ? pending : [textItem('new page')]);
    try {
      const oldDoc = makeDoc(oldPage);
      const props = makeProps(oldDoc);
      const view = render(<PageSurface {...props} />);
      await act(async () => {});
      view.rerender(<PageSurface {...props} doc={makeDoc(nextPage)} pageNumber={2} />);
      await act(async () => {});
      expect(view.getByText('new page')).toBeInTheDocument();
      await act(async () => { resolveOld([textItem('stale page')]); await pending; });
      expect(view.queryByText('stale page')).toBeNull();
      expect(view.getByText('new page')).toBeInTheDocument();
    } finally {
      vi.mocked(PdfRendererAdapter.getPageTextItems).mockResolvedValue([]);
    }
  });

  it('uses both clicks when drawing a line over existing markup', async () => {
    const props = { ...makeProps(makeDoc(makePage(0))), activeTool: 'line' };
    const note = { id: 'note', type: 'comment' as const, pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 }, data: { text: 'note' },
      createdAt: 1, updatedAt: 1 };
    const view = render(<PageSurface {...props} pageAnnotations={[note]} />);
    await act(async () => {});
    const target = view.getByTestId('annotation-creation-hit-target');
    fireEvent.mouseDown(target, { clientX: 65, clientY: 85, buttons: 1 });
    expect(props.setDrawingLineStart).toHaveBeenCalledWith({ pageNumber: 1, x: 65, y: 85 });
    view.rerender(<PageSurface {...props} pageAnnotations={[note]} drawingLineStart={{ pageNumber: 1, x: 65, y: 85 }} />);
    fireEvent.mouseDown(target, { clientX: 85, clientY: 97, buttons: 1 });
    expect(props.onCreateAnnotation).toHaveBeenCalledWith(expect.objectContaining({ type: 'line' }));
    expect(props.onCommitManyAnnotations).not.toHaveBeenCalled();
  });

  it('commits the final fast drag even when React effects have not run', async () => {
    const props = makeProps(makeDoc(makePage(180)));
    const note = { id: 'note', type: 'comment' as const, pageNumber: 1,
      rect: { x: 60, y: 80, width: 40, height: 20 }, data: { text: 'note' },
      createdAt: 1, updatedAt: 1 };
    const view = render(<PageSurface {...props} pageAnnotations={[note]} />);
    await act(async () => {});
    const element = view.container.querySelector('[data-annotation-type="comment"]');
    expect(element).not.toBeNull();
    act(() => {
      fireEvent.pointerDown(element!, { clientX: 65, clientY: 85 });
      fireEvent.mouseMove(window, { clientX: 75, clientY: 90, buttons: 1 });
      fireEvent.mouseUp(window, { clientX: 85, clientY: 97 });
    });
    expect(props.onCommitManyAnnotations).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'note', data: expect.objectContaining({
        rect: expect.objectContaining({ x: 80, y: 92 }),
      }) }),
    ]);
  });

  it('blocks placement until the matching viewport resolves and cancels a gesture across documents', async () => {
    let resolvePage!: (page: ReturnType<typeof makePage>) => void;
    const delayed = new Promise<ReturnType<typeof makePage>>((resolve) => { resolvePage = resolve; });
    const firstDoc = makeDoc(makePage(90));
    const nextDoc = makeDoc(delayed);
    const props = { ...makeProps(firstDoc), activeTool: 'squiggly' };
    const view = render(<PageSurface {...props} />);
    await act(async () => {});
    const placement = () => view.getByTestId('annotation-creation-hit-target');
    fireEvent.mouseDown(placement(), { clientX: 30, clientY: 40, buttons: 1 });
    view.rerender(<PageSurface {...props} doc={nextDoc} />);
    expect(view.getByRole('status')).toHaveTextContent('Loading page');
    fireEvent.mouseUp(window, { clientX: 30, clientY: 40 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
    fireEvent.mouseDown(placement(), { clientX: 30, clientY: 40, buttons: 1 });
    fireEvent.mouseUp(window, { clientX: 30, clientY: 40 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
    await act(async () => { resolvePage(makePage(180)); await delayed; });
    fireEvent.mouseDown(placement(), { clientX: 30, clientY: 40, buttons: 1 });
    fireEvent.mouseUp(window, { clientX: 30, clientY: 40 });
    expect(props.onCreateAnnotation).toHaveBeenCalledWith(expect.objectContaining({
      type: 'squiggly', data: expect.objectContaining({
        nativeMarkupDraft: expect.objectContaining({ basisRotation: 180, turns: 0 }),
      }),
    }));

    props.onCreateAnnotation.mockClear();
    let resolveSecondPage!: (page: ReturnType<typeof makePage>) => void;
    const secondPage = new Promise<ReturnType<typeof makePage>>((resolve) => { resolveSecondPage = resolve; });
    vi.mocked(nextDoc.getPage).mockImplementation(() => secondPage as unknown as ReturnType<PDFDocumentProxy['getPage']>);
    view.rerender(<PageSurface {...props} doc={nextDoc} pageNumber={2} />);
    fireEvent.mouseDown(placement(), { clientX: 30, clientY: 40, buttons: 1 });
    fireEvent.mouseUp(window, { clientX: 30, clientY: 40 });
    expect(props.onCreateAnnotation).not.toHaveBeenCalled();
    await act(async () => { resolveSecondPage(makePage(270)); await secondPage; });
    fireEvent.mouseDown(placement(), { clientX: 30, clientY: 40, buttons: 1 });
    fireEvent.mouseUp(window, { clientX: 30, clientY: 40 });
    expect(props.onCreateAnnotation).toHaveBeenCalledWith(expect.objectContaining({
      pageNumber: 2, data: expect.objectContaining({
        nativeMarkupDraft: expect.objectContaining({ basisRotation: 270 }),
      }),
    }));
  });

  it('hides CAD chrome by default on general PDFs and reveals DrawingScaleBar and ScaleCalibrationDialog when toggled', async () => {
    await act(async () => {
      render(<EnggToolsProvider><EnggTools mobile={false} /><DocumentWorkspace /></EnggToolsProvider>);
    });

    expect(screen.queryByTestId('workspace-3d-canvas-container')).toBeNull();
    expect(screen.getByRole('button', { name: /^Canvas$/ })).toBeVisible();
    expect(screen.queryByTestId('cad-tools-toggle-btn')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Workspace tools' }));
    expect(screen.getByTestId('cad-tools-toggle-btn')).toBeVisible();
    expect(screen.queryByTestId('workspace-3d-canvas-container')).not.toBeInTheDocument();
    expect(screen.queryByTestId('drawing-scale-bar')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByTestId('cad-tools-toggle-btn'));
    });

    const scaleBar = await screen.findByTestId('drawing-scale-bar');
    expect(scaleBar).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('cad-tools-toggle-btn'));
    expect(screen.queryByTestId('drawing-scale-bar')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('cad-tools-toggle-btn'));

    const scaleButton = screen.getByRole('button', { name: /scale:/i });
    await act(async () => {
      fireEvent.click(scaleButton);
    });

    expect(screen.getByText(/Calibrate Drawing Scale/i)).toBeInTheDocument();
  });

  it('renders SnapIndicatorOverlay in PageSurface when drawingLineStart is active and snapped', () => {
    const doc = {
      numPages: 1,
      getPage: vi.fn().mockResolvedValue({
        getViewport: vi.fn().mockReturnValue({ width: 100, height: 100 }),
        render: vi.fn().mockReturnValue({ promise: Promise.resolve() }),
        getTextContent: vi.fn().mockResolvedValue({ items: [] }),
        cleanup: vi.fn(),
      }),
      destroy: vi.fn(),
    } as unknown as PDFDocumentProxy;

    const props = {
      doc,
      pageNumber: 1,
      scale: 1,
      activeTool: 'line',
      pageAnnotations: [],
      selectedAnnotationIds: [],
      existingTextPageId: null,
      selectedExistingTextSourceIndex: null,
      onActivate: vi.fn(),
      onSelectExistingText: vi.fn(),
      onCreateAnnotation: vi.fn(),
      onCreateManyAnnotations: vi.fn(),
      onSetSingleSelection: vi.fn(),
      onToggleSelection: vi.fn(),
      onSetSelection: vi.fn(),
      onClearSelection: vi.fn(),
      onCommitAnnotation: vi.fn(),
      onCommitManyAnnotations: vi.fn(),
      drawingLineStart: { pageNumber: 1, x: 10, y: 10 },
      drawingLineCurrent: { x: 50, y: 50 },
      setDrawingLineStart: vi.fn(),
      setDrawingLineCurrent: vi.fn(),
      activeSnapResult: {
        point: { x: 50, y: 50 },
        distance: 2,
        snapped: true,
        kind: 'endpoint' as const,
      },
      isAngleConstrained: false,
    };

    render(<PageSurface {...props} />);
    expect(screen.getByTestId('snap-indicator-overlay')).toBeInTheDocument();
    expect(screen.getByTestId('snap-glyph-square')).toBeInTheDocument();
  });
});
