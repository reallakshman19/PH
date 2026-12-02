import { describe, expect, it } from 'vitest';
import {
  extractPipelineCoordinates,
  generatePipelineCoordinateCsv,
  generateXmlBuilderCoordinateTsv,
  pdfPointsToRealMm,
} from './pipelineCoordinateExport';
import { computeCoordinatePatches } from './table-store/reverseTransform';
import type { PdfAnnotation } from '../annotations/types';
import type { ScaleCalibration } from '../annotations/calibration';

describe('pipelineCoordinateExport engine', () => {
  const cal100: ScaleCalibration = {
    scaleRatio: 100,
    unit: 'mm',
    precision: 0,
  };

  it('accurately converts PDF points to real-world millimeters at 1:100 scale', () => {
    // 72 points = 1 inch = 25.4 mm. At 1:100, real world = 2540 mm.
    const mm = pdfPointsToRealMm(72, 100);
    expect(mm).toBeCloseTo(2540, 1);
  });

  it('extracts start and end nodes for a 2D line annotation', () => {
    const lineAnn: PdfAnnotation = {
      id: 'line-1',
      type: 'line',
      pageNumber: 1,
      rect: { x: 72, y: 144, width: 72, height: 0 },
      createdAt: 1,
      updatedAt: 1,
      data: {
        text: '/LINE-1001/B1',
      },
    };

    const rows = extractPipelineCoordinates([lineAnn], () => cal100, {
      startNodeNumber: 100,
      nodeIncrement: 10,
      defaultElevationZ: 101000,
    });

    expect(rows).toHaveLength(2);
    // Node 100 (start)
    expect(rows[0].nodeNumber).toBe(100);
    expect(rows[0].branchName).toBe('/LINE-1001/B1');
    expect(rows[0].x).toBeCloseTo(2540, 0);
    expect(rows[0].y).toBeCloseTo(5080, 0);
    expect(rows[0].z).toBe(101000);
    expect(rows[0].lengthToNextMm).toBeCloseTo(2540, 0);

    // Node 110 (end)
    expect(rows[1].nodeNumber).toBe(110);
    expect(rows[1].x).toBeCloseTo(5080, 0);
    expect(rows[1].y).toBeCloseTo(5080, 0);
    expect(rows[1].z).toBe(101000);
  });

  it('extracts sequential nodes and segment lengths for multi-vertex pipe runs', () => {
    const pipeRunAnn: PdfAnnotation = {
      id: 'pipe-run-1',
      type: 'line',
      pageNumber: 1,
      rect: { x: 0, y: 0, width: 216, height: 144 },
      createdAt: 1,
      updatedAt: 1,
      data: {
        branchName: '/CUSTOM-4"-P8810212/B1',
        // 3 vertices: (72, 72) -> (144, 72) -> (144, 144)
        points: [72, 72, 144, 72, 144, 144],
      },
    };

    const rows = extractPipelineCoordinates([pipeRunAnn], () => cal100, {
      startNodeNumber: 200,
      nodeIncrement: 10,
      defaultElevationZ: 95000,
    });

    expect(rows).toHaveLength(3);
    expect(rows[0].nodeNumber).toBe(200);
    expect(rows[0].x).toBeCloseTo(2540, 0);
    expect(rows[0].y).toBeCloseTo(2540, 0);
    expect(rows[0].z).toBe(95000);
    expect(rows[0].lengthToNextMm).toBeCloseTo(2540, 0);

    expect(rows[1].nodeNumber).toBe(210);
    expect(rows[1].x).toBeCloseTo(5080, 0);
    expect(rows[1].y).toBeCloseTo(2540, 0);
    expect(rows[1].lengthToNextMm).toBeCloseTo(2540, 0);

    expect(rows[2].nodeNumber).toBe(220);
    expect(rows[2].x).toBeCloseTo(5080, 0);
    expect(rows[2].y).toBeCloseTo(5080, 0);
    expect(rows[2].lengthToNextMm).toBeUndefined();
  });

  it('formats exact TSV compatible with XML Builder > Coordinates', () => {
    const rows = [
      {
        branchName: '/CUSTOM-4"-P8810212-31441C4-PP/B1',
        nodeNumber: 100,
        x: 200000,
        y: -1098000,
        z: 101000,
        pageNumber: 1,
        annotationId: 'ann-1',
      },
      {
        branchName: '/CUSTOM-4"-P8810212-31441C4-PP/B1',
        nodeNumber: 110,
        x: 200500,
        y: -1098000,
        z: 101000,
        pageNumber: 1,
        annotationId: 'ann-1',
      },
    ];

    const tsv = generateXmlBuilderCoordinateTsv(rows);
    const expected =
      'BranchName\tNodeNumber\tX\tY\tZ\n' +
      '/CUSTOM-4"-P8810212-31441C4-PP/B1\t100\t200000\t-1098000\t101000\n' +
      '/CUSTOM-4"-P8810212-31441C4-PP/B1\t110\t200500\t-1098000\t101000';

    expect(tsv).toBe(expected);
  });

  it('formats detailed CSV with headers and length deltas', () => {
    const rows = [
      {
        branchName: '/BRANCH-1/B1',
        nodeNumber: 100,
        x: 1000,
        y: 2000,
        z: 3000,
        pageNumber: 1,
        annotationId: 'ann-1',
        lengthToNextMm: 500,
      },
    ];

    const csv = generatePipelineCoordinateCsv(rows);
    expect(csv).toContain('BranchName,NodeNumber,X_mm,Y_mm,Z_mm,LengthToNext_mm,Page,AnnotationId');
    expect(csv).toContain('"/BRANCH-1/B1",100,1000,2000,3000,500,1,"ann-1"');
  });

  it('performs true 3D isometric routing with vertical risers/drops and spatial cut length', () => {
    // Pipe run drawn on isometric sheet:
    // (72, 72) -> vertical up to (72, 0) [dy = -72, +EL riser]
    // -> -30° CAD (South) to (144, 41.57) and +30° CAD (East) to (216, 0)
    const isoPipeRun: PdfAnnotation = {
      id: 'pipe-iso-1',
      type: 'line',
      pageNumber: 1,
      rect: { x: 0, y: 0, width: 240, height: 200 },
      createdAt: 1,
      updatedAt: 1,
      data: {
        branchName: '/ISO-RUN/B1',
        // Start at (72, 72), draw UP on sheet to (72, 0) [dy = -72, vertical riser],
        // then South (-30° CAD) to (144, 41.57), then East (+30° CAD) to (216, 0)
        points: [72, 72, 72, 0, 144, 41.57, 216, 0],
      },
    };

    const rows = extractPipelineCoordinates([isoPipeRun], () => cal100, {
      startNodeNumber: 100,
      nodeIncrement: 10,
      defaultElevationZ: 100000,
      routingMode: 'isometric',
    });

    expect(rows).toHaveLength(4);
    // Node 100: baseline
    expect(rows[0].nodeNumber).toBe(100);
    expect(rows[0].z).toBe(100000);

    // Node 110: vertical riser UP (+2540 mm elevation)
    expect(rows[1].nodeNumber).toBe(110);
    expect(rows[1].z).toBeCloseTo(102540, 0);
    expect(rows[0].lengthToNextMm).toBeCloseTo(2540, 0);

    // Node 120: -30° CAD segment = -North (-Y, South) in elevation plane
    expect(rows[2].nodeNumber).toBe(120);
    expect(rows[2].z).toBeCloseTo(102540, 0);
    expect(rows[2].x).toBe(rows[1].x);
    expect(rows[2].y).toBeLessThan(rows[1].y);
    expect(rows[1].lengthToNextMm).toBeGreaterThan(0);

    // Node 130: +30° CAD segment = +East (+X) in elevation plane
    expect(rows[3].nodeNumber).toBe(130);
    expect(rows[3].z).toBeCloseTo(102540, 0);
    expect(rows[3].x).toBeGreaterThan(rows[2].x);
    expect(rows[3].y).toBe(rows[2].y);
  });

  it('respects custom node elevations when provided', () => {
    const lineAnn: PdfAnnotation = {
      id: 'line-elev',
      type: 'line',
      pageNumber: 1,
      rect: { x: 0, y: 0, width: 72, height: 72 },
      createdAt: 1,
      updatedAt: 1,
      data: {
        branchName: '/ELEV-LINE/B1',
        points: [0, 0, 72, 0],
      },
    };

    const rows = extractPipelineCoordinates([lineAnn], () => cal100, {
      startNodeNumber: 100,
      defaultElevationZ: 100000,
      nodeElevations: {
        100: 105000,
        110: 107500,
      },
    });

    expect(rows).toHaveLength(2);
    expect(rows[0].z).toBe(105000);
    expect(rows[1].z).toBe(107500);
    // 3D spatial hypotenuse between (0, 0, 105000) and (2540, 0, 107500):
    // dx = 2540, dz = 2500 -> hypot ~ 3564 mm
    expect(rows[0].lengthToNextMm).toBeCloseTo(3564, -1);
  });

  it('does not double-offset page-space perimeter-takeoff polylines and preserves coordinateSpace in reverseTransform', () => {
    const portedPipe: PdfAnnotation = {
      id: 'pipe-page-space-1',
      type: 'perimeter-takeoff',
      pageNumber: 1,
      rect: { x: 72, y: 72, width: 144, height: 72 },
      createdAt: 1,
      updatedAt: 1,
      data: {
        coordinateSpace: 'page',
        isPipeRun: true,
        branchName: '4"-P-202-CS',
        points: [72, 72, 216, 72, 216, 144],
      },
    };

    const rows = extractPipelineCoordinates([portedPipe], () => cal100, {
      startNodeNumber: 100,
      nodeIncrement: 10,
      defaultElevationZ: 100000,
    });

    expect(rows).toHaveLength(3);
    expect(rows[0].branchName).toBe('4"-P-202-CS');
    // Node 100 must stay at 72pt = 2540mm (NOT 144pt = 5080mm!)
    expect(rows[0].x).toBeCloseTo(2540, 0);
    expect(rows[0].y).toBeCloseTo(2540, 0);
    // Node 110 at 216pt = 7620mm
    expect(rows[1].x).toBeCloseTo(7620, 0);
    expect(rows[1].y).toBeCloseTo(2540, 0);
    // Node 120 at (216pt, 144pt) = (7620mm, 5080mm)
    expect(rows[2].x).toBeCloseTo(7620, 0);
    expect(rows[2].y).toBeCloseTo(5080, 0);

    // Reverse transform edit of node 110 x -> 10160 mm (288pt)
    const modifiedRows = rows.map((r) => (r.nodeNumber === 110 ? { ...r, x: 10160 } : r));
    const patches = computeCoordinatePatches(
      [portedPipe],
      modifiedRows,
      { 'coordinates:110:x': true },
      () => cal100,
    );

    expect(patches).toHaveLength(1);
    expect(patches[0].patch.data?.coordinateSpace).toBe('page');
    expect(patches[0].patch.data?.points).toEqual([72, 72, 288, 72, 216, 144]);
    expect(patches[0].patch.rect).toEqual({ x: 72, y: 72, width: 216, height: 72 });
  });
});
