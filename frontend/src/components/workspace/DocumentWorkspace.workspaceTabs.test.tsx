import { EnggTools, EnggToolsProvider } from '@/components/shell/EnggTools';
import type { ReactNode } from 'react';
import { render, screen, act, fireEvent, waitFor, within } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { DocumentWorkspace } from './DocumentWorkspace';
import '@/core/annotations/register-all';
import { useSessionStore } from '@/core/session/store';
import { useEditorStore } from '@/core/editor/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { closeTakeoffWorkspace } from '@/core/cad-modeling/takeoffPresentation';
import { useCadModelingStore } from '@/core/cad-modeling/store';

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver =
  ResizeObserverMock as unknown as typeof ResizeObserver;

vi.mock('@/adapters/pdf-renderer/PdfRendererAdapter', () => {
  const doc = {
    numPages: 2,
    destroy: vi.fn(),
    getPage: vi.fn().mockResolvedValue({
      getViewport: vi.fn().mockReturnValue({ width: 800, height: 1000 }),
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

vi.mock('virtua', () => ({
  Virtualizer: ({ children }: { children: ReactNode }) => <div data-testid="vlist">{children}</div>,
}));

describe('DocumentWorkspace - opt-in 3D Canvas', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    closeTakeoffWorkspace();
    useCadModelingStore.getState().reset();
    useSessionStore.setState({
      workingBytes: new Uint8Array([1, 2, 3]),
      documentKey: 'test-doc-tabs',
      pageCount: 2,
      viewState: {
        currentPageId: null,
        currentPage: 1,
        zoom: 100,
        fitMode: 'manual',
        viewMode: 'continuous',
      },
      setZoom: vi.fn(),
    });
    useEditorStore.setState({
      activeMode: 'annotate',
      activeTool: 'select',
      inspectorTab: 'properties',
      cadToolsOpen: false,
    });
    useAnnotationStore.setState({
      annotations: [
        {
          id: 'pipe-1',
          type: 'line',
          pageNumber: 1,
          rect: { x: 100, y: 100, width: 200, height: 0 },
          createdAt: 1,
          updatedAt: 1,
          data: {
            x1: 100,
            y1: 100,
            x2: 300,
            y2: 100,
            systemType: 'pipe',
            nominalSize: '4"',
          },
        },
      ],
      pageCalibrations: {
        1: { scaleRatio: 100, unit: 'mm', precision: 0 },
      },
    });

    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      clearRect: vi.fn(),
      drawImage: vi.fn(),
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });

  it('keeps CAD and Takeoff in 2D without a viewer or an extrusion', async () => {
    await act(async () => {
      render(<EnggToolsProvider><EnggTools mobile={false} /><DocumentWorkspace /></EnggToolsProvider>);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Workspace tools' }));
    const toolbar = screen.getByRole('toolbar', { name: 'Engineering workspace tools' });
    expect(within(toolbar).getByRole('button', { name: '3D Canvas' })).toBeVisible();
    const pdf = screen.getByRole('region', { name: 'Normal PDF' });
    const annotations = useAnnotationStore.getState().annotations;
    const source = useSessionStore.getState().workingBytes;
    fireEvent.click(screen.getByRole('button', { name: 'Open Canvas & MTO' }));
    const mto = await screen.findByTestId('takeoff-inspector-tab', {}, { timeout: 10_000 });
    expect(within(pdf).queryByTestId('takeoff-inspector-tab')).not.toBeInTheDocument();
    expect(mto.closest('#engineering-workspace-pane')).not.toBeNull();
    expect(pdf.querySelector('[data-engineering-label]')).toBeNull();
    expect(useAnnotationStore.getState().annotations).toBe(annotations);
    expect(useSessionStore.getState().workingBytes).toBe(source);
    fireEvent.keyDown(window, { key: '3', ctrlKey: true });
    expect(screen.queryByTestId('piping-3d-viewer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('cad-3d-viewport-dock')).not.toBeInTheDocument();
    expect(useCadModelingStore.getState().harvestedLoops).toEqual([]);
  });

  it('returns to the same PDF viewport, tool, and toolbar focus', async () => {
    await act(async () => {
      render(<EnggToolsProvider><EnggTools mobile={false} /><DocumentWorkspace /></EnggToolsProvider>);
    });

    const pdfViewport = screen.getByTestId('vlist');
    fireEvent.click(screen.getByRole('button', { name: 'Workspace tools' }));
    const trigger = screen.getByRole('button', { name: '3D Canvas' });
    fireEvent.click(trigger);
    expect(await screen.findByTestId('piping-3d-viewer', {}, { timeout: 10_000 })).toBeVisible();
    expect(screen.getByTestId('vlist')).toBe(pdfViewport);
    expect(pdfViewport).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Return to 2D' }));
    expect(pdfViewport).toBeVisible();
    expect(screen.queryByTestId('workspace-3d-canvas-container')).not.toBeInTheDocument();
    expect(useEditorStore.getState()).toMatchObject({
      activeMode: 'annotate',
      activeTool: 'select',
      inspectorTab: 'properties',
    });
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('harvests profiles after activation and clears them when the viewer closes', async () => {
    useAnnotationStore.setState({
      annotations: [
        {
          id: 'rect-loop-1',
          type: 'shape-rect',
          pageNumber: 1,
          rect: { x: 50, y: 50, width: 120, height: 80 },
          createdAt: 1,
          updatedAt: 1,
          data: {},
        },
      ],
    });
    useEditorStore.setState({ activeMode: 'draw', activeTool: 'shape-rect' });

    await act(async () => {
      render(<EnggToolsProvider><EnggTools mobile={false} /><DocumentWorkspace /></EnggToolsProvider>);
    });

    expect(screen.getByTestId('cad-continuous-modeling-hud')).toBeInTheDocument();
    expect(useCadModelingStore.getState().harvestedLoops).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Workspace tools' }));
    fireEvent.click(screen.getByRole('button', { name: '3D Canvas' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Extrusion & Embedded 3D' }, { timeout: 10_000 }));
    expect(useCadModelingStore.getState().harvestedLoops).toHaveLength(1);
    fireEvent.click(screen.getByTestId('inspector-btn-toggle-viewport'));
    expect(screen.getByTestId('cad-3d-viewport-dock')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Return to 2D' }));
    expect(screen.queryByTestId('cad-3d-viewport-dock')).not.toBeInTheDocument();
    expect(useCadModelingStore.getState().harvestedLoops).toEqual([]);
  });
});
