import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PdfAnnotation } from '../annotations/types';
import { useAnnotationStore } from '../annotations/store';
import { useEditorStore } from '../editor/store';
import { useSessionStore } from '../session/store';
import {
  DEFAULT_SCALE_CALIBRATION,
  computeRealWorldDistance,
  resolveEffectiveCalibration,
  rescaleAnnotationForScaleChange,
} from '../annotations/calibration';
import {
  applyPageScaleCalibration,
  detectDefaultRescaleGeometry,
} from '../annotations/scaleController';
import { computeTakeoffSummary } from '../annotations/takeoffExport';
import { extractPipelineCoordinates } from './pipelineCoordinateExport';
import { extractPipelineBranches } from './pipelineBranchExport';
import { extractFullXmlBuilderModel } from './pipelineModelAggregator';
import { usePipingTableStore } from './table-store/pipingTableStore';
import { buildCustomInputModel } from './caesar-engine/customInputModel';
import { buildDirectCaesarXmlFromTables } from './caesar-engine/customInputXmlWriter';
import { buildVolumetricPipingScene } from '../cad-3d/pipingVolumeBuilder';
import { renderSceneMeshesToCanvas2D } from '../cad-3d/software3dRenderer';
import { buildCameraMatrix4 } from '../cad-3d/webgl3dRenderer';
import { deriveNextBranchTag, deriveNextStartNodeNumber } from './branchHelpers';

function makePolyline(
  id: string,
  points: number[],
  extraData: Record<string, unknown> = {},
): PdfAnnotation {
  const xs = points.filter((_, idx) => idx % 2 === 0);
  const ys = points.filter((_, idx) => idx % 2 === 1);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return {
    id,
    type: 'perimeter-takeoff',
    pageNumber: 1,
    rect: {
      x: minX,
      y: minY,
      width: Math.max(8, Math.max(...xs) - minX),
      height: Math.max(8, Math.max(...ys) - minY),
    },
    data: {
      points,
      coordinateSpace: 'page',
      isPipeRun: true,
      branchName: '/CUSTOM-4"-PIPE/B1',
      ...extraData,
    },
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('Unified 2D / Coordinate / 3D Piping Geometry, Scale & Branch Suite', () => {
  beforeEach(() => {
    useAnnotationStore.setState({
      annotations: [],
      selectedAnnotationIds: [],
      pageCalibrations: {},
    });
    useEditorStore.setState({
      cadGridMode: 'none',
      cadGridSpacing: 20,
    });
    usePipingTableStore.setState({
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
    });
  });

  describe('Scale & Calibration alignment (Snap 2)', () => {
    it('resolveEffectiveCalibration prefers authoritative pageCalibrations over stale annotation scale', () => {
      const resolved = resolveEffectiveCalibration(
        { scaleRatio: 10, unit: 'mm', precision: 1 },
        { dimensionScale: 100, dimensionUnit: 'mm', dimensionPrecision: 0 },
      );
      expect(resolved).toEqual({ scaleRatio: 10, unit: 'mm', precision: 1 });
    });

    it('rescaleAnnotationForScaleChange resizes geometry by old/new factor while preserving real-world lengths', () => {
      const poly = makePolyline('p1', [100, 100, 172, 100], {
        dimensionScale: 100,
        dimensionUnit: 'mm',
        dimensionPrecision: 0,
      });
      const cal100 = { scaleRatio: 100, unit: 'mm' as const, precision: 0 };
      const cal50 = { scaleRatio: 50, unit: 'mm' as const, precision: 0 };

      const beforeLen = computeRealWorldDistance({ x: 100, y: 100 }, { x: 172, y: 100 }, cal100);
      const patch = rescaleAnnotationForScaleChange(poly, 100, 50, { x: 200, y: 200 }, cal50, true);
      expect(patch).not.toBeNull();
      const nextPts = patch!.data!.points!;
      // 72pt * (100/50 = 2) -> 144pt on paper
      expect(Math.hypot(nextPts[2] - nextPts[0], nextPts[3] - nextPts[1])).toBeCloseTo(144, 3);
      const afterLen = computeRealWorldDistance(
        { x: nextPts[0], y: nextPts[1] },
        { x: nextPts[2], y: nextPts[3] },
        cal50,
      );
      expect(afterLen).toBeCloseTo(beforeLen, 1);
      expect(patch!.data!.dimensionScale).toBe(50);
    });

    it('publishes rescaled annotations and calibration in one store update', async () => {
      const p1 = makePolyline('p1', [100, 200, 172, 200], { dimensionScale: 100 });
      const dim = {
        id: 'd1',
        type: 'line' as const,
        pageNumber: 1,
        rect: { x: 100, y: 50, width: 72, height: 10 },
        data: {
          isDimension: true,
          p1: { x: 100, y: 55 },
          p2: { x: 172, y: 55 },
          dimensionScale: 100,
          dimensionUnit: 'mm' as const,
          dimensionPrecision: 0,
        },
        createdAt: 1,
        updatedAt: 1,
      };
      useAnnotationStore.setState({
        annotations: [p1, dim],
        pageCalibrations: { 1: DEFAULT_SCALE_CALIBRATION },
      });
      useSessionStore.setState({ pageGraph: null });

      const changes = vi.fn();
      const unsubscribe = useAnnotationStore.subscribe(changes);
      try {
        await expect(applyPageScaleCalibration(
          1,
          { scaleRatio: 200, unit: 'mm', precision: 0 },
          'page',
          { rescaleGeometry: true, defaultPageDimensions: { width: 600, height: 800 } },
        )).resolves.toBe(true);
        expect(changes).toHaveBeenCalledTimes(1);
      } finally {
        unsubscribe();
      }

      const updatedPoly = useAnnotationStore.getState().annotations[0];
      const pts = updatedPoly.data.points!;
      // 1:100 -> 1:200 halves paper size (72pt -> 36pt) while keeping real-world length fixed
      expect(Math.hypot(pts[2] - pts[0], pts[3] - pts[1])).toBeCloseTo(36, 2);
      expect(useAnnotationStore.getState().getPageCalibration(1).scaleRatio).toBe(200);
    });
  });

  describe('Disconnected runs, unmarked PDF lines & node alignment', () => {
    it('prevents 150 -> 160 bridging across disconnected polylines in Coords, 3D volume, and CAESAR XML', () => {
      const poly1 = makePolyline('poly-1', [
        100, 100,
        150, 100,
        150, 160,
        200, 160,
        200, 120,
        120, 120,
      ]); // 6 nodes: 100..150
      const poly2 = makePolyline('poly-2', [
        300, 300,
        380, 300,
        450, 300,
      ]); // 3 nodes: 160..180, intentionally sharing same branchName

      const model = extractFullXmlBuilderModel(
        [poly1, poly2],
        () => ({ scaleRatio: 10, unit: 'mm', precision: 0 }),
        { branchName: '/CUSTOM-4"-PIPE/B1', routingMode: 'plan' },
      );

      expect(model.coordinateRows.map((r) => r.nodeNumber)).toEqual([
        100, 110, 120, 130, 140, 150, 160, 170, 180,
      ]);
      // Terminal node 150 of poly-1 must have undefined lengthToNextMm (never bridges to 160)
      const row150 = model.coordinateRows.find((r) => r.nodeNumber === 150)!;
      expect(row150.lengthToNextMm).toBeUndefined();

      // 3D volumetric builder must NOT create a diagonal pipe from 150 -> 160
      const scene = buildVolumetricPipingScene(model);
      const segs = scene.parts.filter((p) => p.kind === 'pipe_segment');
      expect(segs.some((s) => s.fromNode === 150 && s.toNode === 160)).toBe(false);
      // Run 1 = 5 segments, Run 2 = 2 segments
      expect(segs.length).toBe(7);

      // CAESAR XML must split into 2 branches cleanly without invalid <DisconnectedRun> tag
      const cii = buildCustomInputModel(model);
      expect(cii.branches.length).toBe(2);
      const xml = buildDirectCaesarXmlFromTables(model);
      expect(xml).not.toContain('<DisconnectedRun>');
    });

    it('filters unmarked imported vector lines while keeping pipe-run polylines & explicit lines', () => {
      const unmarkedVector: PdfAnnotation = {
        id: 'vec-border',
        type: 'line',
        pageNumber: 1,
        rect: { x: 10, y: 10, width: 400, height: 10 },
        data: {
          points: [0, 5, 400, 5],
          coordinateSpace: 'rect-local',
          importedFromPdfVector: true,
          nativeLineIntent: 'geometry',
        },
        createdAt: 1,
        updatedAt: 1,
      };
      const taggedPipe = makePolyline('pipe-1', [50, 50, 150, 50]);
      const cal = () => ({ scaleRatio: 10, unit: 'mm' as const, precision: 0 });
      const rows = extractPipelineCoordinates([unmarkedVector, taggedPipe], cal);
      expect(rows.every((r) => r.annotationId === 'pipe-1')).toBe(true);
    });

    it('uses horizontal centerline (not box diagonal) for points-less line annotations', () => {
      const lineNoPts: PdfAnnotation = {
        id: 'line-nopoints',
        type: 'line',
        pageNumber: 1,
        rect: { x: 100, y: 200, width: 72, height: 24 },
        data: { isPipeRun: true },
        createdAt: 1,
        updatedAt: 1,
      };
      const rows = extractPipelineCoordinates([lineNoPts], () => ({ scaleRatio: 1, unit: 'mm', precision: 0 }));
      expect(rows.length).toBe(2);
      expect(rows[0].y).toBe(rows[1].y);
      // 100pt -> 35.28mm (35mm), 172pt -> 60.68mm (61mm) => delta = 26mm and lengthToNextMm === 26
      expect(rows[1].x - rows[0].x).toBe(26);
      expect(rows[0].lengthToNextMm).toBe(26);
    });
  });

  describe('Isometric axis alignment, invertYAxis, pre-rounding & reverse transform', () => {
    it('maps +30° right-up to +East and +150° left-up to +North with continuous dy=0 transition', () => {
      const cal = () => ({ scaleRatio: 1, unit: 'mm' as const, precision: 0 });
      const lenPt = 100;
      const cos30 = Math.cos(Math.PI / 6);
      const sin30 = Math.sin(Math.PI / 6);

      // +30 deg right-up on screen: (+cos30, -sin30)
      const eastPoly = makePolyline('iso-east', [
        200, 200,
        200 + lenPt * cos30, 200 - lenPt * sin30,
      ]);
      const eastRows = extractPipelineCoordinates([eastPoly], cal, { routingMode: 'isometric' });
      expect(eastRows[1].x - eastRows[0].x).toBeGreaterThan(30);
      expect(Math.abs(eastRows[1].y - eastRows[0].y)).toBeLessThanOrEqual(1);

      // +150 deg left-up on screen: (-cos30, -sin30) -> +North
      const northPoly = makePolyline('iso-north', [
        200, 200,
        200 - lenPt * cos30, 200 - lenPt * sin30,
      ]);
      const northRows = extractPipelineCoordinates([northPoly], cal, { routingMode: 'isometric' });
      expect(Math.abs(northRows[1].x - northRows[0].x)).toBeLessThanOrEqual(1);
      expect(northRows[1].y - northRows[0].y).toBeGreaterThan(30);

      // Smooth continuity across dy = 0 (horizontal segment no flip discontinuity)
      const hUp = makePolyline('h-up', [100, 100, 200, 99.9]);
      const hDown = makePolyline('h-dn', [100, 100, 200, 100.1]);
      const rUp = extractPipelineCoordinates([hUp], cal, { routingMode: 'isometric' });
      const rDn = extractPipelineCoordinates([hDown], cal, { routingMode: 'isometric' });
      expect(Math.abs((rUp[1].x - rUp[0].x) - (rDn[1].x - rDn[0].x))).toBeLessThanOrEqual(2);
      expect(Math.abs((rUp[1].y - rUp[0].y) - (rDn[1].y - rDn[0].y))).toBeLessThanOrEqual(2);
    });

    it('maintains exact lengthToNextMm parity with rounded (X,Y,Z) diffs and preserves nodeElevations[nodeNumber] on round-trip', () => {
      const poly = makePolyline('poly-iso', [100, 200, 172, 200, 172, 128], {
        startNodeNumber: 100,
        nodeIncrement: 10,
        elevationZ: 100000,
        nodeElevations: { 120: 99500 },
      });
      const cal = () => ({ scaleRatio: 10, unit: 'mm' as const, precision: 0 });
      const rows = extractPipelineCoordinates([poly], cal, { routingMode: 'plan', invertYAxis: true, pageHeightPt: 800 });

      expect(rows[2].nodeNumber).toBe(120);
      expect(rows[2].z).toBe(99500);
      for (let i = 0; i < rows.length - 1; i++) {
        const a = rows[i];
        const b = rows[i + 1];
        expect(a.lengthToNextMm).toBe(Math.round(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)));
      }

      // Sync to table store, edit Node 110 Z and X, apply back to sheet, re-sync
      const store = usePipingTableStore.getState();
      store.syncFromAnnotations([poly], cal, { routingMode: 'plan', invertYAxis: true, pageHeightPt: 800 });
      store.updateCoordinateRow(110, { z: 98000, y: rows[1].y + 100 });
      const updatedRows = usePipingTableStore.getState().coordinateRows;
      expect(updatedRows[0].lengthToNextMm).toBe(
        Math.round(Math.hypot(updatedRows[1].x - updatedRows[0].x, updatedRows[1].y - updatedRows[0].y, updatedRows[1].z - updatedRows[0].z)),
      );

      const patches = store.computeAnnotationPatches([poly], cal);
      expect(patches.length).toBe(1);
      expect(patches[0].patch.data?.nodeElevations?.[110]).toBe(98000);
      expect(patches[0].patch.data?.nodeElevations?.[120]).toBe(99500);
    });
  });

  describe('Software 3D renderer vs WebGL pitch alignment', () => {
    it('projects +Z elevation points upward consistently across both WebGL matrix and Software2D camera', () => {
      const camera = { azimuthDeg: 35, elevationDeg: 25, distance: 500, target: { x: 0, y: 0, z: 0 }, panOffset: { x: 0, y: 0 } };
      const mat = buildCameraMatrix4(camera, 400, 300);
      // Clip Y for point (0, 0, +100): out[9] * 100 = f * cosEl * 100 > 0
      expect(mat[9]).toBeGreaterThan(0);

      // Verify software renderer runs cleanly on ground grid & cylinder mesh without inverted throw
      const model = extractFullXmlBuilderModel(
        [makePolyline('v1', [50, 50, 150, 50])],
        () => DEFAULT_SCALE_CALIBRATION,
        { routingMode: 'plan' },
      );
      const scene = buildVolumetricPipingScene(model);
      const calls: string[] = [];
      const mockCtx = {
        canvas: { width: 400, height: 300 },
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        fillRect: () => calls.push('fillRect'),
        beginPath: () => calls.push('beginPath'),
        moveTo: () => {},
        lineTo: () => {},
        closePath: () => {},
        fill: () => {},
        stroke: () => calls.push('stroke'),
      } as unknown as CanvasRenderingContext2D;

      renderSceneMeshesToCanvas2D(
        mockCtx,
        scene.parts.map((p) => ({ id: p.id, mesh: p.mesh, color: p.color })),
        camera,
        { drawGroundGrid: true, viewMode: 'shaded' },
      );
      expect(calls).toContain('fillRect');
      expect(calls).toContain('stroke');
    });
  });

  describe('Branch editing, auto-tagging, and TSV paste (Snap 1)', () => {
    it('applies coordinate and branch edits together on the same run', () => {
      const run = makePolyline('both-edits', [0, 0, 72, 0], { dimensionScale: 72 / 25.4 });
      const table = usePipingTableStore.getState();
      table.syncFromAnnotations([run], () => undefined);
      table.updateCoordinateRow(110, { x: 144, z: 10 });
      table.updateBranchRow(100, { boreMm: 250 });

      const patches = table.computeAnnotationPatches([run], () => undefined);
      expect(patches).toHaveLength(1);
      expect(patches[0].patch.data).toMatchObject({
        points: [0, 0, 144, 0],
        nodeElevations: { 110: 10 },
        boreMm: 250,
      });
    });

    it('matches supports, valves and displacements to the closest sheet vertex under North-Up', () => {
      const run = makePolyline('vertical', [0, 100, 0, 700]);
      const support: PdfAnnotation = {
        ...run,
        id: 'support',
        type: 'piping-support',
        data: { anchor: { x: 0, y: 100 } },
      };
      const valve: PdfAnnotation = { ...support, id: 'valve', type: 'piping-valve' };
      const displacement: PdfAnnotation = {
        ...support,
        id: 'displacement',
        type: 'textbox',
        data: { text: 'DX=10' },
      };
      const model = extractFullXmlBuilderModel(
        [run, support, valve, displacement],
        () => ({ scaleRatio: 72 / 25.4, unit: 'mm', precision: 0 }),
        { invertYAxis: true, pageHeightPt: 800 },
      );
      expect(model.coordinateRows.map(({ y }) => y)).toEqual([700, 100]);
      expect(model.restraintRows.map(({ nodeNumber }) => nodeNumber)).toEqual([100]);
      expect(model.weightRows.map(({ nodeNumber }) => nodeNumber)).toEqual([100]);
      expect(model.dtxrRows.map(({ nodeNumber }) => nodeNumber)).toEqual([100]);
    });

    it('keeps node numbers and table edits with their own run when changing page scope', () => {
      const first = makePolyline('scope-first', [0, 0, 72, 0]);
      const second = { ...makePolyline('scope-second', [0, 0, 144, 0]), pageNumber: 2 };
      const table = usePipingTableStore.getState();
      const syncPage = (page: number) => table.syncFromAnnotations([first, second], () => undefined, {}, page);
      syncPage(1);
      table.updateCoordinateRow(110, { x: 3000 });
      table.updateBranchRow(100, { boreMm: 250 });

      syncPage(2);
      expect(table.getFullModel().coordinateRows.map(({ nodeNumber, x }) => [nodeNumber, x])).toEqual([[120, 0], [130, 5080]]);
      expect(table.getFullModel().branchRows[0].boreMm).toBe(100);
      expect(table.computeAnnotationPatches([first, second], () => undefined)).toEqual([]);

      syncPage(1);
      expect(table.getFullModel().coordinateRows.at(-1)?.x).toBe(3000);
      expect(table.getFullModel().branchRows[0].boreMm).toBe(250);
    });

    it('auto-increments /B2, /B3 branch tags for disjoint runs without colliding', () => {
      const ann1 = makePolyline('a1', [0, 0, 50, 0], { branchName: '/CUSTOM-4"-PIPE/B1' });
      const ann2 = makePolyline('a2', [100, 0, 150, 0], { branchName: '/CUSTOM-4"-PIPE/B2' });
      expect(deriveNextBranchTag('/CUSTOM-4"-PIPE/B1', [])).toBe('/CUSTOM-4"-PIPE/B1');
      expect(deriveNextBranchTag('/CUSTOM-4"-PIPE/B1', [ann1])).toBe('/CUSTOM-4"-PIPE/B2');
      expect(deriveNextBranchTag('/CUSTOM-4"-PIPE/B1', [ann1, ann2])).toBe('/CUSTOM-4"-PIPE/B3');
    });

    it('commits inline branch edits (branchName, boreMm, wallThickness, pipingP1, t1-t3, fluidDensity) back into annotation data', () => {
      const poly = makePolyline('b-ann', [100, 100, 200, 100]);
      const cal = () => DEFAULT_SCALE_CALIBRATION;
      const store = usePipingTableStore.getState();
      store.syncFromAnnotations([poly], cal);
      store.updateBranchRow(100, {
        branchName: '/CUSTOM-6"-PIPE/B2',
        boreMm: 150,
        outerDiameterMm: 168.3,
        wallThickness: 7.11,
        p1: 25,
        t1: 220,
        t2: 120,
        fluidDensity: 0.85,
      });

      const patches = store.computeAnnotationPatches([poly], cal);
      expect(patches.length).toBe(1);
      const patchedAnn: PdfAnnotation = {
        ...poly,
        data: { ...poly.data, ...patches[0].patch.data },
      };
      expect(patchedAnn.data.branchName).toBe('/CUSTOM-6"-PIPE/B2');
      expect(patchedAnn.data.boreMm).toBe(150);
      expect(patchedAnn.data.outerDiameterMm).toBe(168.3);
      expect(patchedAnn.data.pipingP1).toBe(25);
      expect(patchedAnn.data.fluidDensity).toBe(0.85);

      // Re-extracting branches reads all updated specs back cleanly
      const coords = extractPipelineCoordinates([patchedAnn], cal);
      const branches = extractPipelineBranches(coords, [patchedAnn]);
      expect(branches[0]).toMatchObject({
        branchName: '/CUSTOM-6"-PIPE/B2',
        boreMm: 150,
        outerDiameterMm: 168.3,
        wallThickness: 7.11,
        p1: 25,
        t1: 220,
        t2: 120,
        fluidDensity: 0.85,
      });
    });

    it('parses branch TSV clipboard rows into the Branches table', () => {
      const poly = makePolyline('b-tsv', [100, 100, 200, 100]);
      const store = usePipingTableStore.getState();
      store.syncFromAnnotations([poly], () => DEFAULT_SCALE_CALIBRATION);
      const ok = store.pasteTsvToTable(
        'branches',
        'branchName\tnodeNumber\tboreMm\twallThickness\tp1\tt1\tt2\tt3\tfluidDensity\n/STEAM-8"/B1\t100\t200\t8.18\t42\t380\t350\t25\t0.15',
      );
      expect(ok).toBe(true);
      const row = usePipingTableStore.getState().branchRows[0];
      expect(row).toMatchObject({
        branchName: '/STEAM-8"/B1',
        boreMm: 200,
        wallThickness: 8.18,
        p1: 42,
        t1: 380,
        t2: 350,
        t3: 25,
        fluidDensity: 0.15,
      });
    });

    it('preserves X/Y coordinates when editing Z on non-vertical isometric segments and propagates shifts downstream', () => {
      // +30 deg CAD (East) -> +150 deg CAD (North) -> +30 deg CAD (East)
      const lenPt = 72;
      const dx30 = lenPt * (Math.sqrt(3) / 2);
      const dy30 = -lenPt * 0.5;
      const p0 = { x: 100, y: 200 };
      const p1 = { x: p0.x + dx30, y: p0.y + dy30 };
      const p2 = { x: p1.x - dx30, y: p1.y + dy30 };
      const p3 = { x: p2.x + dx30, y: p2.y + dy30 };
      const poly = makePolyline('iso-z-rt', [p0.x, p0.y, p1.x, p1.y, p2.x, p2.y, p3.x, p3.y], {
        routingMode: 'isometric',
        elevationZ: 0,
      });

      const cal = () => ({ scaleRatio: 10, unit: 'mm' as const, precision: 0 });
      const store = usePipingTableStore.getState();
      store.syncFromAnnotations([poly], cal, { routingMode: 'isometric', defaultElevationZ: 0 });
      const before = usePipingTableStore.getState().coordinateRows;

      // Edit Z of non-vertical node 110 (0 -> 500): must keep X, Y untouched without tilting 2D angle
      store.updateCoordinateRow(110, { z: 500 });
      let patches = store.computeAnnotationPatches([poly], cal);
      const patchedZOnly: PdfAnnotation = {
        ...poly,
        data: { ...poly.data, ...patches[0].patch.data },
      };
      const afterZEdit = extractPipelineCoordinates([patchedZOnly], cal, {
        routingMode: 'isometric',
        defaultElevationZ: 0,
      });
      expect(afterZEdit[1].x).toBe(before[1].x);
      expect(afterZEdit[1].y).toBe(before[1].y);
      expect(afterZEdit[1].z).toBe(500);

      // Edit 110.x (+500 mm): downstream vertices 120->130 must stay parallel & equal length
      store.clearDirtyCells();
      store.syncFromAnnotations([poly], cal, { routingMode: 'isometric', defaultElevationZ: 0 });
      store.updateCoordinateRow(110, { x: before[1].x + 500 });
      patches = store.computeAnnotationPatches([poly], cal);
      const patchedShift: PdfAnnotation = {
        ...poly,
        data: { ...poly.data, ...patches[0].patch.data },
      };
      const afterShift = extractPipelineCoordinates([patchedShift], cal, {
        routingMode: 'isometric',
        defaultElevationZ: 0,
      });
      expect(afterShift[1].x - afterShift[0].x).toBeCloseTo((before[1].x - before[0].x) + 500, -1);
      // Downstream segment 120 -> 130 preserves its original delta (no distortion)
      expect(afterShift[3].x - afterShift[2].x).toBeCloseTo(before[3].x - before[2].x, -1);
      expect(afterShift[3].y - afterShift[2].y).toBeCloseTo(before[3].y - before[2].y, -1);
    });

    it('unifies uncalibrated page fallback across MTO, Coords, 2D and scale rescaling + tracks explicit Blank Canvas', () => {
      const page2Pipe: PdfAnnotation = {
        ...makePolyline('p2-run', [100, 100, 172, 100], { dimensionScale: 10, dimensionUnit: 'mm', dimensionPrecision: 0 }),
        pageNumber: 2,
      };
      // Page 2 has NO entry in pageCalibrations, only annotation.data.dimensionScale = 10
      useAnnotationStore.setState({ annotations: [page2Pipe], pageCalibrations: {} });
      useSessionStore.setState({
        isBlankCanvas: true,
        fileName: 'Pump Line.pdf',
        documentKey: 'sha256-opaque',
      });
      useEditorStore.setState({ cadGridMode: 'none' });

      expect(detectDefaultRescaleGeometry(2)).toBe(true);

      const mto = computeTakeoffSummary([page2Pipe], () => undefined);
      const coords = extractPipelineCoordinates([page2Pipe], () => undefined);
      // 72pt @ 1:10 = 254mm (must match MTO and Coords equally)
      expect(Math.round(mto.totalLinearLength)).toBe(254);
      expect(coords[0].lengthToNextMm).toBe(254);

      // Rescaling uncalibrated page 2 from its 1:10 dimensionScale -> 1:20 must halve geometry (10/20 = 0.5x), not 5x
      applyPageScaleCalibration(
        2,
        { scaleRatio: 20, unit: 'mm', precision: 0 },
        'page',
        { rescaleGeometry: true, defaultPageDimensions: { width: 600, height: 800 } },
      );
      const rescaled = useAnnotationStore.getState().annotations[0];
      const pts = rescaled.data.points!;
      expect(Math.hypot(pts[2] - pts[0], pts[3] - pts[1])).toBeCloseTo(36, 2);
    });

    it('isolates branch rename from corrupting target-branch annotations, includes line runs, and syncs OD on Bore edit', () => {
      const b1 = makePolyline('ann-b1', [0, 0, 72, 0], {
        branchName: '/B1',
        boreMm: 100,
        outerDiameterMm: 114.3,
        wallThickness: 6.02,
      });
      const b2 = makePolyline('ann-b2', [0, 200, 72, 200], {
        branchName: '/B2',
        startNodeNumber: 120,
        boreMm: 200,
        outerDiameterMm: 219.1,
        wallThickness: 8.18,
      });
      const plainLine: PdfAnnotation = {
        id: 'plain-line',
        type: 'line',
        pageNumber: 1,
        rect: { x: 0, y: 0, width: 50, height: 10 },
        data: { points: [0, 5, 50, 5], branchName: '/L1', startNodeNumber: 200 },
        createdAt: 1,
        updatedAt: 1,
      };
      expect(deriveNextBranchTag('/L1', [plainLine])).toBe('/L1/B2');
      expect(deriveNextStartNodeNumber([plainLine])).toBe(220);

      // Rename /B1 -> /B2 and change Bore 100 -> 250 without renaming b2 or corrupting b2 specs
      const store = usePipingTableStore.getState();
      const cal = () => DEFAULT_SCALE_CALIBRATION;
      store.syncFromAnnotations([b1, b2], cal);
      store.updateBranchRow(100, {
        branchName: '/B2',
        boreMm: 250,
        outerDiameterMm: undefined,
      });

      const patches = store.computeAnnotationPatches([b1, b2], cal);
      expect(patches.map((p) => p.id)).toEqual(['ann-b1']);

      const updatedB1: PdfAnnotation = { ...b1, data: { ...b1.data, ...patches[0].patch.data } };
      // Check extraction gives DN 250 OD (273.0 mm) instead of stale 114.3 mm or /B2 collision
      const coords = extractPipelineCoordinates([updatedB1, b2], cal);
      const branches = extractPipelineBranches(coords, [updatedB1, b2]);
      expect(branches).toHaveLength(2);
      expect(branches[0].outerDiameterMm).toBe(273.0);
      expect(branches[1]).toMatchObject({ boreMm: 200, outerDiameterMm: 219.1 });

      // Duplicate node numbers across distinct branches do not overwrite in customInputModel
      const cii = buildCustomInputModel({
        coordinateRows: [
          { branchName: '/A', nodeNumber: 100, x: 0, y: 0, z: 0, pageNumber: 1, annotationId: 'a1' },
          { branchName: '/B', nodeNumber: 100, x: 500, y: 0, z: 0, pageNumber: 2, annotationId: 'b1' },
        ],
        branchRows: [
          { branchName: '/A', nodeNumber: 100, annotationId: 'a1', boreMm: 100, wallThickness: 6.02, p1: 16, t1: 150 },
          { branchName: '/B', nodeNumber: 100, annotationId: 'b1', boreMm: 200, wallThickness: 8.18, p1: 40, t1: 300 },
        ],
        restraintRows: [],
        weightRows: [],
        dtxrRows: [],
      });
      expect(cii.branches).toHaveLength(2);
      expect(cii.branches.find((b) => b.branchName === '/A')?.p1).toBe('16');
      expect(cii.branches.find((b) => b.branchName === '/B')?.p1).toBe('40');
    });
  });
});
