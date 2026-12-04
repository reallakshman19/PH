import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import { useOcrStore } from '@/core/ocr/ocrStore';
import { createOcrRegion, type OcrRegion } from '@/core/ocr/ocrRegionModel';
import { useSessionStore } from '@/core/session/store';
import { createOcrExecutionPolicy } from '@/core/ocr/ocrExecutionPolicy';
import { OcrRegionActionPanel } from '../OcrRegionActionPanel';

describe('OcrRegionActionPanel', () => {
  beforeEach(() => {
    useOcrStore.getState().clearOcr();
  });

  it('renders empty state when no region selected', () => {
    render(
      <OcrRegionActionPanel
        region={null}
        pageInput={null}
      />,
    );

    expect(screen.getByTestId('ocr-region-action-empty')).toBeTruthy();
  });

  it('runs region OCR and shows result preview', async () => {
    render(
      <OcrRegionActionPanel
        region={registerRegion(makeTextRegion())}
        pageInput={{
          pageIndex: 0,
          imageBytes: new Uint8Array([1, 2, 3]),
          width: 595,
          height: 842,
        }}
      />,
    );

    fireEvent.click(screen.getByTestId('ocr-region-run'));

    await waitFor(() => {
      expect(screen.getByTestId('ocr-region-result-preview')).toBeTruthy();
    });

    expect(screen.getByText(/Region OCR completed/)).toBeTruthy();
    expect(screen.getByText(/Writer OCR Demo/)).toBeTruthy();
  });

  it('uses original pixels for equations and sends an explicit page cleanup override to the crop renderer', async () => {
    const area = registerRegion({
      ...makeTextRegion(),
      mode: 'review',
      exportMark: 'equation',
    });
    const policy = createOcrExecutionPolicy({ preset: 'high', preprocessing: { mode: 'sauvola', sauvolaWindowRadius: 9 } });
    const resolvePageInput = vi.fn(async () => ({
      pageInput: {
        pageIndex: 0,
        imageBytes: new Uint8Array([1, 2, 3]),
        width: 595,
        height: 842,
        rasterWidth: 250,
        rasterHeight: 170,
      },
      rasterized: true,
    }));

    function Area() {
      const region = useOcrStore(state => state.regions.find(item => item.id === area.id));
      return <OcrRegionActionPanel
        region={region ?? null}
        pageInput={null}
        processingPolicy={policy}
        canPrepareImage
        resolvePageInput={resolvePageInput}
      />;
    }

    render(<Area />);
    expect(screen.getByText('Automatic image-to-LaTeX is unavailable.', { exact: false })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Read visible characters' }));
    await waitFor(() => expect(screen.getByTestId('ocr-area-input-receipt')).toHaveTextContent('Original pixels'));
    expect(resolvePageInput).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: area.id }),
      expect.any(AbortSignal),
      expect.objectContaining({ preprocessing: { mode: 'none' } }),
    );

    fireEvent.change(screen.getByLabelText('Image cleanup for this area'), { target: { value: 'page-settings' } });
    expect(screen.queryByTestId('ocr-area-input-receipt')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Read visible characters' }));
    await waitFor(() => expect(screen.getByTestId('ocr-area-input-receipt')).toHaveTextContent('Adaptive threshold'));
    expect(resolvePageInput).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: area.id, imageCleanup: 'page-settings' }),
      expect.any(AbortSignal),
      { scale: policy.rasterScale, maxCanvasPixels: policy.maxCanvasPixels, preprocessing: policy.preprocessing },
    );
    expect(useOcrStore.getState().regions.find(item => item.id === area.id)?.latexConfirmed).not.toBe(true);
  });

  it('converts region OCR result to Writer richTextBox', async () => {
    let created: WriterElementV2 | null = null;

    render(
      <OcrRegionActionPanel
        region={registerRegion(makeTextRegion())}
        pageInput={{
          pageIndex: 0,
          imageBytes: new Uint8Array([1, 2, 3]),
          width: 595,
          height: 842,
        }}
        onWriterElementCreated={(element) => {
          created = element;
        }}
      />,
    );

    fireEvent.click(screen.getByTestId('ocr-region-run'));

    await waitFor(() => {
      expect(screen.getByTestId('ocr-region-result-preview')).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId('ocr-region-output-mode'), {
      target: {
        value: 'richTextBox',
      },
    });

    fireEvent.click(screen.getByTestId('ocr-region-convert'));

    expect(created).not.toBeNull();
    const element = created as unknown as WriterElementV2;
    expect(element.type).toBe('richTextBox');
    expect(element.plainText).toContain('Writer OCR Demo');
    expect(screen.getByText('Created Writer element: richTextBox.')).toBeTruthy();
  });

  it('converts table region OCR result to Writer tableBox', async () => {
    let created: WriterElementV2 | null = null;

    useOcrStore.getState().setOcrProfileId('table-heavy');

    render(
      <OcrRegionActionPanel
        region={registerRegion(makeTableRegion())}
        pageInput={{
          pageIndex: 0,
          imageBytes: new Uint8Array([1, 2, 3]),
          width: 595,
          height: 842,
        }}
        onWriterElementCreated={(element) => {
          created = element;
        }}
      />,
    );

    fireEvent.click(screen.getByTestId('ocr-region-run'));

    await waitFor(() => {
      expect(screen.getByTestId('ocr-region-result-preview')).toBeTruthy();
    });

    expect(screen.getByTestId('ocr-region-output-mode')).toHaveValue('tableBox');

    fireEvent.click(screen.getByTestId('ocr-region-convert'));

    expect(created).not.toBeNull();
    const element = created as unknown as WriterElementV2;
    expect(element.type).toBe('tableBox');
    expect(element.tableData?.columns).toHaveLength(2);
  });

  it('holds older OCR regions whose saved coordinates have no source provenance', () => {
    const fresh = makeTextRegion();
    const legacy: OcrRegion = {
      ...fresh,
      bbox: { ...fresh.bbox },
    };
    delete legacy.geometryProvenance;
    registerRegion(legacy);
    const onRegionResult = vi.fn();

    render(
      <OcrRegionActionPanel
        region={legacy}
        pageInput={{
          pageIndex: 0,
          imageBytes: new Uint8Array([1, 2, 3]),
          width: 595,
          height: 842,
        }}
        onRegionResult={onRegionResult}
      />,
    );

    expect(screen.getByTestId('ocr-region-geometry-review')).toHaveTextContent(
      /Review Required/,
    );
    expect(screen.getByTestId('ocr-region-run')).toBeDisabled();
    expect(onRegionResult).not.toHaveBeenCalled();
    const persisted = useOcrStore.getState().regions[0]!;
    expect(persisted.bbox).toEqual(legacy.bbox);
    expect(persisted.geometryProvenance).toBeUndefined();
  });

  it('shows message when no page input is available', () => {
    render(
      <OcrRegionActionPanel
        region={registerRegion(makeTextRegion())}
        pageInput={null}
      />,
    );

    expect(screen.getByTestId('ocr-region-run')).toBeDisabled();
  });

  it('does not publish when the owning document changes while the OCR crop is pending', async () => {
    const region = registerRegion(makeTextRegion());
    const onRegionResult = vi.fn();
    let releaseCrop!: (resolved: {
      pageInput: {
        pageIndex: number;
        imageBytes: Uint8Array;
        width: number;
        height: number;
      };
      diagnostics: [];
    }) => void;
    const resolvePageInput = vi.fn(() => new Promise<{
      pageInput: {
        pageIndex: number;
        imageBytes: Uint8Array;
        width: number;
        height: number;
      };
      diagnostics: [];
    }>((resolve) => {
      releaseCrop = resolve;
    }));

    render(
      <OcrRegionActionPanel
        region={region}
        pageInput={null}
        resolvePageInput={resolvePageInput}
        onRegionResult={onRegionResult}
      />,
    );
    fireEvent.click(screen.getByTestId('ocr-region-run'));
    await waitFor(() => expect(resolvePageInput).toHaveBeenCalledTimes(1));

    act(() => {
      useOcrStore.getState().clearOcr();
      useSessionStore.setState({ documentKey: 'different-document' });
    });
    await act(async () => {
      releaseCrop({
        pageInput: {
          pageIndex: 0,
          imageBytes: new Uint8Array([1, 2, 3]),
          width: 595,
          height: 842,
        },
        diagnostics: [],
      });
    });

    expect(onRegionResult).not.toHaveBeenCalled();
    expect(screen.queryByTestId('ocr-region-result-preview')).toBeNull();
  });

  it('uses async page input resolver when supplied', async () => {
    let resolverCalled = false;

    render(
      <OcrRegionActionPanel
        region={registerRegion(makeTextRegion())}
        pageInput={null}
        resolvePageInput={async (region) => {
          resolverCalled = true;

          return {
            pageInput: {
              pageIndex: region.pageIndex,
              imageBytes: new Uint8Array([1, 2, 3]),
              width: 595,
              height: 842,
              region: region.bbox,
            },
            diagnostics: [
              {
                level: 'info',
                code: 'OCR_REGION_RASTERIZED',
                pageIndex: region.pageIndex,
                message: 'Synthetic async region rasterization completed.',
              },
            ],
          };
        }}
      />,
    );

    fireEvent.click(screen.getByTestId('ocr-region-run'));

    await waitFor(() => {
      expect(screen.getByTestId('ocr-region-result-preview')).toBeTruthy();
    });

    expect(resolverCalled).toBe(true);
    expect(screen.getByTestId('ocr-region-input-diagnostics')).toBeTruthy();
    expect(screen.getByText(/Synthetic async region rasterization completed/)).toBeTruthy();
  });

  it('previews MathJax SVG, requires Save and confirm for equations, and clears confirmation on edit', async () => {
    const eqRegion = createOcrRegion({
      id: 'region-eq-panel',
      geometryProvenance: 'pdf-user-space-v2',
      documentFingerprint: 'doc-region-action',
      pageId: 'page-1',
      pageIndex: 0,
      mode: 'review',
      exportMark: 'equation',
      reviewedLatex: 'F=Gm_1m_2/r^2',
      latexConfirmed: false,
      bbox: { x: 60, y: 500, width: 240, height: 44 },
      now: '2026-11-28T00:00:00.000Z',
    });
    registerRegion(eqRegion);

    const LiveHarness = () => {
      const liveRegion = useOcrStore((s) => s.regions.find((r) => r.id === 'region-eq-panel') ?? null);
      return (
        <OcrRegionActionPanel
          region={liveRegion}
          pageInput={null}
        />
      );
    };

    render(<LiveHarness />);

    const previewBox = screen.getByTestId('ocr-region-equation-svg');
    await waitFor(() => {
      expect(previewBox.querySelector('svg')).not.toBeNull();
    });
    expect(previewBox.querySelector('img')).toBeNull();
    expect(screen.getByTestId('ocr-region-equation-status')).toHaveTextContent('Unresolved (exports crop)');

    fireEvent.click(screen.getByTestId('ocr-region-save-confirm-latex'));

    await waitFor(() => {
      expect(screen.getByTestId('ocr-region-equation-status')).toHaveTextContent('Confirmed LaTeX');
    });
    const confirmedRegion = useOcrStore.getState().regions.find((r) => r.id === 'region-eq-panel');
    expect(confirmedRegion?.latexConfirmed).toBe(true);
    expect(confirmedRegion?.reviewedLatex).toBe('F=Gm_1m_2/r^2');

    // Editing a confirmed expression clears confirmation until saved again
    const editor = screen.getByTestId('ocr-region-equation-editor') as HTMLTextAreaElement;
    fireEvent.change(editor, {
      target: {
        value: 'G=6.67\\times10^{-11}\\ \\mathrm{N\\,m^2/kg^2}',
      },
    });

    await waitFor(() => {
      expect(screen.getByTestId('ocr-region-equation-status')).toHaveTextContent('Unresolved (exports crop)');
      expect(previewBox.querySelector('svg')).not.toBeNull();
    });
    const editedRegion = useOcrStore.getState().regions.find((r) => r.id === 'region-eq-panel');
    expect(editedRegion?.latexConfirmed).toBe(false);
    expect(previewBox.querySelector('img')).toBeNull();
  });
});

function registerRegion(region: OcrRegion): OcrRegion {
  // An OCR Area is only executable while its exact source document owns it.
  // Keep the selected region in the same store used by the live UI.
  useSessionStore.setState({ documentKey: null, pageGraph: null, activeRevisionId: null });
  useOcrStore.getState().upsertOcrRegion(region);
  return region;
}

function makeTextRegion() {
  return createOcrRegion({
    id: 'region-text-action',
    geometryProvenance: 'pdf-user-space-v2',
    documentFingerprint: 'doc-region-action',
    pageIndex: 0,
    mode: 'text',
    bbox: {
      x: 60,
      y: 620,
      width: 420,
      height: 180,
    },
    now: '2026-01-01T00:00:00.000Z',
  });
}

function makeTableRegion() {
  return createOcrRegion({
    id: 'region-table-action',
    geometryProvenance: 'pdf-user-space-v2',
    documentFingerprint: 'doc-region-action',
    pageIndex: 0,
    mode: 'table',
    bbox: {
      x: 60,
      y: 460,
      width: 420,
      height: 220,
    },
    now: '2026-01-01T00:00:00.000Z',
  });
}
