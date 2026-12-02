import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScaleCalibrationDialog } from '../dialogs/ScaleCalibrationDialog';
import { PipingTableGrid } from './PipingTableGrid';
import { TakeoffInspectorTab } from './TakeoffInspectorTab';
import { InspectorPanel } from './InspectorPanel';
import { Piping3DViewer } from './Piping3DViewer';
import { PerimeterTakeoffNode } from '../annotations/PerimeterTakeoffNode';
import { DimensionNode } from '../annotations/DimensionNode';
import { CadDraftingToolbar } from '../cad/CadDraftingToolbar';
import Cad3DWorkspace from '../cad/Cad3DWorkspace';
import { useAnnotationStore } from '@/core/annotations/store';
import { useEditorStore } from '@/core/editor/store';
import { useSessionStore } from '@/core/session/store';
import { useCadModelingStore } from '@/core/cad-modeling/store';
import { usePipingTableStore } from '@/core/pipeline-geometry/table-store/pipingTableStore';
import { usePipingModelSync } from '@/core/pipeline-geometry/table-store/usePipingModelSync';
import type { PdfAnnotation } from '@/core/annotations/types';

function makePipePoly(
  id: string,
  points: number[],
  branchName = '/CUSTOM-4"-PIPE/B1',
): PdfAnnotation & { type: 'perimeter-takeoff' } {
  return {
    id,
    type: 'perimeter-takeoff',
    pageNumber: 1,
    rect: { x: points[0], y: points[1], width: 100, height: 40 },
    data: {
      points,
      coordinateSpace: 'page',
      isPipeRun: true,
      branchName,
      dimensionScale: 100,
      dimensionUnit: 'mm',
      dimensionPrecision: 0,
    },
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('Unified Branch Management, Scale-to-Canvas & 2D/3D Sync UI', () => {
  beforeEach(() => {
    useAnnotationStore.setState({
      annotations: [],
      selectedAnnotationIds: [],
      activeAnnotationId: null,
      pageCalibrations: {},
    });
    useSessionStore.setState({
      pageCount: 1,
      pageGraph: null,
      viewState: {
        currentPageId: null,
        currentPage: 1,
        zoom: 100,
        fitMode: 'manual',
        viewMode: 'continuous',
      },
    });
    useEditorStore.setState({
      activeTool: 'select',
      inspectorTab: 'properties',
      cadGridMode: 'ortho',
      cadGridSpacing: 20,
      cadIsoplane: 'all',
      cadGridSnap: true,
    });
    useCadModelingStore.setState({
      pipingBranchName: '/CUSTOM-4"-PIPE/B1',
      pipingElevationZ: 100000,
      pipingRoutingMode: 'plan',
    });
    usePipingTableStore.setState({
      activeTableTab: 'coordinates',
      scope: 'page',
      routingMode: 'plan',
      invertYAxis: false,
      activeBranchDraft: null,
      dirtyCells: {},
      coordinateRows: [],
      branchRows: [],
      restraintRows: [],
      weightRows: [],
      dtxrRows: [],
      selectedNodeNumber: null,
    });
  });

  it('ScaleCalibrationDialog supports rescale-geometry vs recalibrate-only mode while preserving 2-arg onApply compatibility', () => {
    const onApply = vi.fn();
    const onApplyWithMode = vi.fn();
    render(
      <ScaleCalibrationDialog
        isOpen={true}
        currentPage={1}
        totalDocumentPages={2}
        currentCalibration={{ scaleRatio: 100, unit: 'mm', precision: 0 }}
        defaultRescaleGeometry={true}
        onClose={vi.fn()}
        onApply={onApply}
        onApplyWithMode={onApplyWithMode}
      />,
    );

    expect(screen.getByTestId('scale-geometry-mode-section')).toBeInTheDocument();
    const radioRescale = screen.getByLabelText(/Rescale drawn geometry to sheet scale/i) as HTMLInputElement;
    const radioOnly = screen.getByLabelText(/Recalibrate measurements only/i) as HTMLInputElement;
    expect(radioRescale.checked).toBe(true);
    expect(radioOnly.checked).toBe(false);

    fireEvent.change(screen.getByLabelText('Scale Ratio (1:X)'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply Calibration/i }));

    expect(onApplyWithMode).toHaveBeenCalledWith(
      { scaleRatio: 20, unit: 'mm', precision: 0 },
      'page',
      { rescaleGeometry: true },
    );
    expect(onApply).not.toHaveBeenCalled();
  });

  it('2D PerimeterTakeoffNode and DimensionNode react immediately to pageCalibrations without 10x/100x mismatch', () => {
    const poly = makePipePoly('p1', [0, 0, 72, 0]); // 72pt = 25.4mm on paper
    const dim: PdfAnnotation & { type: 'line' } = {
      id: 'd1',
      type: 'line',
      pageNumber: 1,
      rect: { x: 0, y: 20, width: 72, height: 10 },
      data: {
        isDimension: true,
        p1: { x: 0, y: 25 },
        p2: { x: 72, y: 25 },
        dimensionScale: 100,
        dimensionUnit: 'mm',
        dimensionPrecision: 0,
      },
      createdAt: 1,
      updatedAt: 1,
    };

    useAnnotationStore.setState({
      annotations: [poly, dim],
      pageCalibrations: { 1: { scaleRatio: 10, unit: 'mm', precision: 0 } },
    });

    const { container } = render(
      <>
        <PerimeterTakeoffNode
          annotation={poly}
          rect={poly.rect}
          scale={1}
          isSelected={false}
          onSelect={vi.fn()}
          onTransformStart={vi.fn()}
        />
        <DimensionNode
          annotation={dim}
          rect={dim.rect}
          scale={1}
          isSelected={false}
          onSelect={vi.fn()}
          onTransformStart={vi.fn()}
        />
      </>,
    );

    // Both nodes must use 1:10 scale -> 254 mm (NOT stale 1:100 -> 2,540 mm)
    const texts = Array.from(container.querySelectorAll('text')).map((t) => t.textContent ?? '');
    expect(texts.some((t) => t.includes('254 mm'))).toBe(true);
    expect(texts.some((t) => t.includes('2,540 mm'))).toBe(false);
  });

  it('PipingTableGrid allows editing branch details inline & expanding NPS/fluid editor in Branches tab', () => {
    const poly = makePipePoly('p-branch', [0, 0, 72, 0]);
    usePipingTableStore.getState().syncFromAnnotations([poly], () => ({ scaleRatio: 100, unit: 'mm', precision: 0 }));
    usePipingTableStore.setState({ activeTableTab: 'branches' });

    const onApplyToSheet = vi.fn();
    render(
      <PipingTableGrid
        onApplyToSheet={onApplyToSheet}
        onResetFromSheet={vi.fn()}
        selectedNode={100}
        onSelectNode={vi.fn()}
        onAddBranchClick={vi.fn()}
      />,
    );

    expect(screen.getByTestId('add-branch-btn')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('edit-branch-btn-100'));
    const editor = screen.getByTestId('branch-detail-editor-100');
    expect(editor).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Edit Branch ASME NPS'), { target: { value: '6"' } });
    fireEvent.change(screen.getByLabelText('Edit Branch P1'), { target: { value: '24' } });

    let branchRow = usePipingTableStore.getState().branchRows[0];
    expect(branchRow.boreMm).toBe(150);
    expect(branchRow.outerDiameterMm).toBe(168.3);
    expect(branchRow.p1).toBe(24);

    // Manual Bore change in pencil drawer must also update/sync outerDiameterMm
    fireEvent.change(screen.getByLabelText('Edit Branch Bore (mm)'), { target: { value: '250' } });
    branchRow = usePipingTableStore.getState().branchRows[0];
    expect(branchRow.boreMm).toBe(250);
    expect(branchRow.outerDiameterMm).toBe(273.0);
  });

  it('TakeoffInspectorTab provides CAD North-Up toggle and + Add Branch workflow', () => {
    useEditorStore.setState({ activeMode: 'view' });
    render(<TakeoffInspectorTab />);

    const northUp = screen.getByTestId('toggle-invert-y-axis') as HTMLInputElement;
    expect(northUp.checked).toBe(false);
    fireEvent.click(northUp);
    expect(usePipingTableStore.getState().invertYAxis).toBe(true);

    fireEvent.click(screen.getByTestId('takeoff-add-branch-btn'));
    expect(screen.getByTestId('takeoff-add-branch-form')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('New Branch Tag'), { target: { value: '/CUSTOM-6"-PIPE/B2' } });
    fireEvent.change(screen.getByLabelText('New Branch NPS Size'), { target: { value: '150' } });
    fireEvent.click(screen.getByTestId('confirm-draw-new-branch-btn'));

    expect(useEditorStore.getState().activeMode).toBe('draw');
    expect(useEditorStore.getState().activeTool).toBe('perimeter-takeoff');
    expect(usePipingTableStore.getState().activeBranchDraft?.branchName).toBe('/CUSTOM-6"-PIPE/B2');
    expect(usePipingTableStore.getState().activeBranchDraft?.boreMm).toBe(150);
  });

  it('InspectorPanel edits full CAD Pipe Run specs and assigns new branch tag', () => {
    const poly = makePipePoly('p-insp', [10, 10, 110, 10], '/CUSTOM-4"-PIPE/B1');
    useAnnotationStore.setState({
      annotations: [poly],
      selectedAnnotationIds: [poly.id],
      activeAnnotationId: poly.id,
    });

    render(<InspectorPanel />);
    expect(screen.getByTestId('inspector-cad-pipe-section')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Pipe Size (NPS)'), { target: { value: '6"' } });
    let updated = useAnnotationStore.getState().annotations[0];
    expect(updated.data.boreMm).toBe(150);
    expect(updated.data.outerDiameterMm).toBe(168.3);

    fireEvent.click(screen.getByTestId('inspector-assign-new-branch-btn'));
    updated = useAnnotationStore.getState().annotations[0];
    expect(updated.data.branchName).toBe('/CUSTOM-4"-PIPE/B2');
  });

  it('CadDraftingToolbar displays scale-aware grid step readout and supports metric step selection', () => {
    useAnnotationStore.setState({
      pageCalibrations: { 1: { scaleRatio: 10, unit: 'mm', precision: 0 } },
    });
    render(<CadDraftingToolbar />);

    const btn = screen.getByTestId('cad-grid-spacing-btn');
    // 20pt * 25.4 / 72 * 10 = 70.56mm -> 71mm
    expect(btn.textContent).toContain('20pt · 71mm @ 1:10');

    fireEvent.change(screen.getByTestId('cad-grid-metric-select'), { target: { value: '100' } });
    // 100mm / 10 * 72 / 25.4 = 28.35pt
    expect(useEditorStore.getState().cadGridSpacing).toBeCloseTo(28.35, 1);
  });

  it('Piping3DViewer does not draw a phantom diagonal segment between disconnected same-branch runs (150 -> 160)', () => {
    render(
      <Piping3DViewer
        model={{
          coordinateRows: [
            { branchName: '/B1', nodeNumber: 100, x: 0, y: 0, z: 100000, annotationId: 'a1', pageNumber: 1, lengthToNextMm: 500 },
            { branchName: '/B1', nodeNumber: 150, x: 500, y: 0, z: 100000, annotationId: 'a1', pageNumber: 1 },
            { branchName: '/B1', nodeNumber: 160, x: 200, y: 800, z: 100000, annotationId: 'a2', pageNumber: 1, lengthToNextMm: 300 },
            { branchName: '/B1', nodeNumber: 170, x: 500, y: 800, z: 100000, annotationId: 'a2', pageNumber: 1 },
          ],
          branchRows: [{ branchName: '/B1', nodeNumber: 100, boreMm: 100, wallThickness: 6.02, p1: 16, t1: 150 }],
          restraintRows: [],
          weightRows: [],
          dtxrRows: [],
        }}
      />,
    );

    const viewer = screen.getByTestId('piping-3d-viewer');
    // Segment length badges should show 500 and 300, NEVER the ~854mm phantom diagonal between 150 and 160
    expect(viewer.textContent).toContain('500');
    expect(viewer.textContent).toContain('300');
    expect(viewer.textContent).not.toContain('854');
  });

  it('Cad3DWorkspace defaults to All Pages scope ("Piping · All Pages") on multi-page docs and allows switching to active page', () => {
    const p1 = makePipePoly('p1-run', [0, 0, 72, 0], '/P1/B1');
    const p2: PdfAnnotation = {
      ...makePipePoly('p2-run', [10, 10, 82, 10], '/P2/B1'),
      pageNumber: 2,
      data: {
        ...makePipePoly('p2-run', [10, 10, 82, 10], '/P2/B1').data,
        startNodeNumber: 200,
      },
    };
    useAnnotationStore.setState({ annotations: [p1, p2] });
    useSessionStore.setState({ pageCount: 2 });
    // Even if store started in page scope before opening 3D view
    usePipingTableStore.setState({ scope: 'page' });

    render(<Cad3DWorkspace pageNumber={1} />);

    expect(usePipingTableStore.getState().scope).toBe('all');
    expect(usePipingTableStore.getState().coordinateRows.some((r) => r.pageNumber === 2)).toBe(true);
    expect(screen.getByRole('button', { name: /Piping · All Pages/i })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('cad3d-scope-page'));
    expect(usePipingTableStore.getState().scope).toBe('page');
    expect(usePipingTableStore.getState().coordinateRows.some((r) => r.pageNumber === 2)).toBe(false);
  });

  it('keeps North-Up coordinates and table edits tied to each run’s page height', () => {
    const calibration = { scaleRatio: 72 / 25.4, unit: 'mm', precision: 0 } as const;
    const first = makePipePoly('first', [0, 72, 72, 72], '/P1/B1');
    const second = makePipePoly('second', [0, 72, 72, 72], '/P2/B1');
    second.pageNumber = 2;
    second.data.startNodeNumber = 200;
    useAnnotationStore.setState({ annotations: [first, second], pageCalibrations: { 1: calibration, 2: calibration } });
    useSessionStore.setState({
      pageCount: 2,
      pageGraph: {
        pages: [
          { width: 500, height: 600, rotation: 0 as const },
          { width: 800, height: 500, rotation: 90 as const },
        ].map((geometry, index) => ({
          pageId: `north-up-${index}`,
          documentKey: 'north-up',
          originalPageNumber: index + 1,
          currentIndex: index,
          ...geometry,
        })),
      },
    });
    usePipingTableStore.setState({ scope: 'all', invertYAxis: true });
    renderHook(() => usePipingModelSync());

    const readY = () => usePipingTableStore.getState().coordinateRows.map((row) => row.y);
    expect(readY()).toEqual([528, 528, 728, 728]);
    act(() => useSessionStore.setState(({ viewState }) => ({
      viewState: { ...viewState, currentPage: 2, currentPageId: 'north-up-1' },
    })));
    expect(readY()).toEqual([528, 528, 728, 728]);

    act(() => usePipingTableStore.getState().updateCoordinateRow(100, { y: 500 }));
    const patches = usePipingTableStore.getState().computeAnnotationPatches([first, second], () => calibration);
    expect(patches).toHaveLength(1);
    expect(patches[0].id).toBe('first');
    expect(patches[0].patch.data?.points).toEqual([0, 100, 72, 72]);
  });
});
