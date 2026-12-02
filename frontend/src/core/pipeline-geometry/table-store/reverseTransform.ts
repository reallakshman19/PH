/**
 * Reverse Transformation Engine: Table -> 2D Annotation Geometry.
 *
 * Converts modified table coordinates (in real-world mm) and component properties
 * back into exact PDF point coordinates and annotation patches.
 *
 * Invariant INV-4: Pure TypeScript domain calculations without UI coupling.
 */

import type { PdfAnnotation, Point2D, Rect, ScaleCalibration } from '../../annotations/types';
import { resolveEffectiveCalibration } from '../../annotations/calibration';
import {
  computeRectFromPagePoints,
  getAnnotationPageVertices,
  resolveAnnotationPointsSpace,
} from '../../annotations/pointsSpace';
import type {
  PipelineBranchRow,
  PipelineCoordinateExportOptions,
  PipelineCoordinateRow,
  PipelineRestraintRow,
  PipelineRoutingMode,
} from '../types';

const SQRT3 = Math.sqrt(3);

/**
 * Converts real-world millimeters back to PDF points (1/72 inch).
 */
export function realMmToPdfPoints(mm: number, scaleRatio: number): number {
  if (scaleRatio <= 0) return 0;
  return (mm / (25.4 * scaleRatio)) * 72;
}

function exportMmToPdfY(
  exportYmm: number,
  scaleRatio: number,
  options: Pick<PipelineCoordinateExportOptions, 'invertYAxis' | 'origin'> | undefined,
  pageHeightPt: number | undefined,
): number {
  const withOrigin = exportYmm + (options?.origin?.y ?? 0);
  if (!options?.invertYAxis) {
    return realMmToPdfPoints(withOrigin, scaleRatio);
  }
  if (pageHeightPt !== undefined && pageHeightPt > 0 && Number.isFinite(pageHeightPt)) {
    return pageHeightPt - realMmToPdfPoints(withOrigin, scaleRatio);
  }
  return realMmToPdfPoints(-withOrigin, scaleRatio);
}

/**
 * Calculates annotation patches for modified coordinate rows.
 */
export function computeCoordinatePatches(
  annotations: PdfAnnotation[],
  coordinateRows: PipelineCoordinateRow[],
  dirtyCells: Record<string, boolean>,
  getCalibration: (page: number) => ScaleCalibration | undefined = () => undefined,
  options?: PipelineCoordinateExportOptions,
): Array<{ id: string; patch: Partial<PdfAnnotation> }> {
  const patches: Array<{ id: string; patch: Partial<PdfAnnotation> }> = [];

  // Group all coordinate rows by annotationId, and track which annotations have dirty nodes
  const allRowsByAnnId = new Map<string, PipelineCoordinateRow[]>();
  const dirtyRowsByAnnId = new Map<string, PipelineCoordinateRow[]>();

  for (const row of coordinateRows) {
    if (!row.annotationId) continue;
    const allList = allRowsByAnnId.get(row.annotationId) ?? [];
    allList.push(row);
    allRowsByAnnId.set(row.annotationId, allList);

    const isNodeDirty =
      dirtyCells[`coordinates:${row.nodeNumber}:x`] ||
      dirtyCells[`coordinates:${row.nodeNumber}:y`] ||
      dirtyCells[`coordinates:${row.nodeNumber}:z`];

    if (isNodeDirty) {
      const list = dirtyRowsByAnnId.get(row.annotationId) ?? [];
      list.push(row);
      dirtyRowsByAnnId.set(row.annotationId, list);
    }
  }

  const originX = options?.origin?.x ?? 0;

  for (const [annId, dirtyRows] of dirtyRowsByAnnId.entries()) {
    const ann = annotations.find((a) => a.id === annId);
    if (!ann) continue;

    const cal = resolveEffectiveCalibration(getCalibration(ann.pageNumber), ann.data);
    const scaleRatio = cal.scaleRatio;
    const pageHeightPt = options?.getPageHeightPt?.(ann.pageNumber) ?? options?.pageHeightPt;
    const annRoutingMode: PipelineRoutingMode =
      ann.data?.routingMode === 'plan' || ann.data?.routingMode === 'isometric'
        ? ann.data.routingMode
        : options?.routingMode ?? 'plan';

    if (ann.type === 'line' || ann.type === 'arrow' || ann.type === 'perimeter-takeoff') {
      const rawVertices = getAnnotationPageVertices(ann);
      const absVertices: Point2D[] =
        rawVertices.length >= 2
          ? rawVertices
          : [
              { x: ann.rect.x, y: ann.rect.y + ann.rect.height / 2 },
              { x: ann.rect.x + ann.rect.width, y: ann.rect.y + ann.rect.height / 2 },
            ];

      let geometryModified = false;
      const nodeElevationsPatch: Record<number, number> = {
        ...((ann.data?.nodeElevations as Record<number, number>) ?? {}),
      };

      if (annRoutingMode === 'isometric') {
        const origVertices = absVertices.map((v) => ({ ...v }));
        const orderedRows = [...(allRowsByAnnId.get(annId) ?? dirtyRows)].sort(
          (a, b) => (a.segmentIndex ?? 0) - (b.segmentIndex ?? 0),
        );

        // Anchor vertex 0 in PDF space unless row 0 X/Y itself was edited
        const row0 = orderedRows[0];
        if (row0) {
          const row0XYDirty =
            dirtyCells[`coordinates:${row0.nodeNumber}:x`] ||
            dirtyCells[`coordinates:${row0.nodeNumber}:y`];
          if (row0XYDirty) {
            const next0X = realMmToPdfPoints(row0.x + originX, scaleRatio);
            const next0Y = exportMmToPdfY(row0.y, scaleRatio, options, pageHeightPt);
            if (Math.abs(absVertices[0].x - next0X) > 0.01 || Math.abs(absVertices[0].y - next0Y) > 0.01) {
              absVertices[0] = { x: next0X, y: next0Y };
              geometryModified = true;
            }
          }
          if (dirtyCells[`coordinates:${row0.nodeNumber}:z`]) {
            nodeElevationsPatch[row0.nodeNumber] = row0.z;
          }
        }

        // Reconstruct segments sequentially, keeping unedited downstream vertices rigidly attached
        // and keeping non-vertical node Z edits in `nodeElevations` without tilting 2D sheet angles.
        for (let i = 1; i < orderedRows.length && i < absVertices.length; i++) {
          const prevRow = orderedRows[i - 1];
          const currRow = orderedRows[i];
          const dX = currRow.x - prevRow.x;
          const dY = currRow.y - prevRow.y;
          const dZ = currRow.z - prevRow.z;

          const origDx = origVertices[i].x - origVertices[i - 1].x;
          const origDy = origVertices[i].y - origVertices[i - 1].y;
          const origAngle = Math.atan2(origDy, origDx);
          const isOrigVertical =
            Math.hypot(origDx, origDy) > 0.01 &&
            Math.abs(Math.abs(origAngle) - Math.PI / 2) < Math.PI / 7;

          const currXYDirty = Boolean(
            dirtyCells[`coordinates:${currRow.nodeNumber}:x`] ||
            dirtyCells[`coordinates:${currRow.nodeNumber}:y`],
          );
          const prevXYDirty = Boolean(
            dirtyCells[`coordinates:${prevRow.nodeNumber}:x`] ||
            dirtyCells[`coordinates:${prevRow.nodeNumber}:y`],
          );
          const segXYDirty = currXYDirty || prevXYDirty;
          const currZDirty = Boolean(dirtyCells[`coordinates:${currRow.nodeNumber}:z`]);
          const prevZDirty = Boolean(dirtyCells[`coordinates:${prevRow.nodeNumber}:z`]);
          const segZDirty = currZDirty || prevZDirty;

          const isNextPureVertical =
            Math.abs(dX) < 0.5 && Math.abs(dY) < 0.5 && Math.abs(dZ) >= 0.5;
          const keepAsVertical =
            Math.abs(dX) < 0.5 &&
            Math.abs(dY) < 0.5 &&
            (isNextPureVertical || (isOrigVertical && segZDirty && !segXYDirty));

          let nextPtX: number;
          let nextPtY: number;

          if (keepAsVertical) {
            nextPtX = absVertices[i - 1].x;
            nextPtY = absVertices[i - 1].y - realMmToPdfPoints(dZ, scaleRatio);
            if (currZDirty) {
              // Pure vertical riser/drop is encoded directly by the 2D vertical vertex Y delta
              delete nodeElevationsPatch[currRow.nodeNumber];
            }
          } else if (segXYDirty) {
            const uxMm = (dX - dY) * (SQRT3 / 2);
            const uyMm = -(dX + dY) / 2;
            let projXMm = uxMm;
            let projYMm = uyMm;

            if (options?.isometricLengthMode !== 'axonometric') {
              const horiz3d = Math.hypot(dX, dY);
              const horiz2d = Math.hypot(uxMm, uyMm);
              if (horiz2d > 1e-6) {
                const scaleH = horiz3d / horiz2d;
                projXMm *= scaleH;
                projYMm *= scaleH;
              }
            }

            nextPtX = absVertices[i - 1].x + realMmToPdfPoints(projXMm, scaleRatio);
            nextPtY = absVertices[i - 1].y + realMmToPdfPoints(projYMm, scaleRatio);
            if (currZDirty) {
              nodeElevationsPatch[currRow.nodeNumber] = currRow.z;
            }
          } else {
            nextPtX = absVertices[i - 1].x + origDx;
            nextPtY = absVertices[i - 1].y + origDy;
            if (currZDirty) {
              nodeElevationsPatch[currRow.nodeNumber] = currRow.z;
            }
          }

          if (Math.hypot(nextPtX - origVertices[i].x, nextPtY - origVertices[i].y) > 0.01) {
            geometryModified = true;
          }
          absVertices[i] = { x: nextPtX, y: nextPtY };
        }
      } else {
        for (const row of dirtyRows) {
          const segIdx = row.segmentIndex ?? 0;
          const xyDirty =
            dirtyCells[`coordinates:${row.nodeNumber}:x`] ||
            dirtyCells[`coordinates:${row.nodeNumber}:y`];
          if (xyDirty && segIdx >= 0 && segIdx < absVertices.length) {
            const newPtX = realMmToPdfPoints(row.x + originX, scaleRatio);
            const newPtY = exportMmToPdfY(row.y, scaleRatio, options, pageHeightPt);

            if (Math.abs(absVertices[segIdx].x - newPtX) > 0.01 || Math.abs(absVertices[segIdx].y - newPtY) > 0.01) {
              absVertices[segIdx] = { x: newPtX, y: newPtY };
              geometryModified = true;
            }
          }
          if (dirtyCells[`coordinates:${row.nodeNumber}:z`]) {
            nodeElevationsPatch[row.nodeNumber] = row.z;
          }
        }
      }

      if (geometryModified && absVertices.length >= 2) {
        const flatPage: number[] = [];
        for (const v of absVertices) {
          flatPage.push(v.x, v.y);
        }
        const newRect: Rect = computeRectFromPagePoints(flatPage, 8);
        const usePageSpace = resolveAnnotationPointsSpace(ann) === 'page';
        const nextPoints: number[] = [];
        for (const v of absVertices) {
          const px = usePageSpace ? v.x : v.x - newRect.x;
          const py = usePageSpace ? v.y : v.y - newRect.y;
          nextPoints.push(Math.round(px * 100) / 100);
          nextPoints.push(Math.round(py * 100) / 100);
        }

        patches.push({
          id: ann.id,
          patch: {
            rect: newRect,
            data: {
              ...ann.data,
              points: nextPoints,
              ...(usePageSpace ? { coordinateSpace: 'page' as const } : {}),
              nodeElevations: nodeElevationsPatch,
            },
          },
        });
      } else {
        // Only elevation Z (or nodeElevations) changed
        patches.push({
          id: ann.id,
          patch: {
            data: {
              ...ann.data,
              nodeElevations: nodeElevationsPatch,
            },
          },
        });
      }
    }
  }

  return patches;
}

const BRANCH_DIRTY_FIELDS: Array<keyof PipelineBranchRow> = [
  'branchName',
  'boreMm',
  'outerDiameterMm',
  'wallThickness',
  'p1',
  't1',
  't2',
  't3',
  'fluidDensity',
  'pipingClass',
  'materialName',
];

/**
 * Calculates annotation patches for modified branch rows (bore, wall, P1, T1, branchName, etc.).
 */
export function computeBranchPatches(
  annotations: PdfAnnotation[],
  branchRows: PipelineBranchRow[],
  coordinateRows: PipelineCoordinateRow[],
  dirtyCells: Record<string, boolean>,
): Array<{ id: string; patch: Partial<PdfAnnotation> }> {
  const patches: Array<{ id: string; patch: Partial<PdfAnnotation> }> = [];

  for (const row of branchRows) {
    const isBranchDirty = BRANCH_DIRTY_FIELDS.some(
      (field) => dirtyCells[`branches:${row.nodeNumber}:${String(field)}`],
    );
    if (!isBranchDirty) continue;

    // Identify ONLY the originating annotation(s) for this source branch run — never match
    // annotations already bearing the new target `row.branchName` on rename!
    const targetAnnIds = new Set<string>();
    const startCoord = coordinateRows.find((c) => c.nodeNumber === row.nodeNumber);
    if (row.annotationId) {
      targetAnnIds.add(row.annotationId);
    } else if (startCoord?.annotationId) {
      targetAnnIds.add(startCoord.annotationId);
    }
    if (targetAnnIds.size === 0 && startCoord?.branchName) {
      for (const c of coordinateRows) {
        if (c.branchName === startCoord.branchName && c.annotationId) {
          targetAnnIds.add(c.annotationId);
        }
      }
    }

    for (const annId of targetAnnIds) {
      const ann = annotations.find((a) => a.id === annId);
      if (!ann) continue;

      const dataPatch: Record<string, unknown> = {
        ...ann.data,
        branchName: row.branchName,
        boreMm: row.boreMm,
        wallThickness: row.wallThickness,
        pipingP1: row.p1,
        t1: row.t1,
      };
      if (typeof row.outerDiameterMm === 'number') {
        dataPatch.outerDiameterMm = row.outerDiameterMm;
      } else if (
        dirtyCells[`branches:${row.nodeNumber}:outerDiameterMm`] ||
        dirtyCells[`branches:${row.nodeNumber}:boreMm`]
      ) {
        dataPatch.outerDiameterMm = undefined;
      }
      if (typeof row.t2 === 'number') dataPatch.t2 = row.t2;
      if (typeof row.t3 === 'number') dataPatch.t3 = row.t3;
      if (typeof row.fluidDensity === 'number') dataPatch.fluidDensity = row.fluidDensity;
      if (row.pipingClass) dataPatch.pipingClass = row.pipingClass;
      if (row.materialName) dataPatch.materialName = row.materialName;
      if (dirtyCells[`branches:${row.nodeNumber}:branchName`]) {
        dataPatch.text = row.branchName;
      }

      patches.push({
        id: ann.id,
        patch: { data: dataPatch },
      });
    }
  }

  return patches;
}

/**
 * Parses TSV clipboard string into typed branch rows.
 * Format: branchName\tnodeNumber\tboreMm\twallThickness\tp1\tt1[\tt2\tt3\tfluidDensity]
 */
export function parseBranchTsv(tsvText: string): Partial<PipelineBranchRow>[] {
  const lines = tsvText.trim().split(/\r?\n/);
  const rows: Partial<PipelineBranchRow>[] = [];

  for (const line of lines) {
    const parts = line.split('\t').map((p) => p.trim());
    if (parts.length < 6) continue;
    const nodeNumber = Number(parts[1]);
    const boreMm = Number(parts[2]);
    const wallThickness = Number(parts[3]);
    const p1 = Number(parts[4]);
    const t1 = Number(parts[5]);
    if (
      !parts[0] ||
      !Number.isFinite(nodeNumber) ||
      !Number.isFinite(boreMm) ||
      !Number.isFinite(wallThickness) ||
      !Number.isFinite(p1) ||
      !Number.isFinite(t1)
    ) {
      continue;
    }

    const row: Partial<PipelineBranchRow> = {
      branchName: parts[0],
      nodeNumber,
      boreMm,
      wallThickness,
      p1,
      t1,
    };
    if (parts[6] !== undefined && parts[6] !== '' && Number.isFinite(Number(parts[6]))) {
      row.t2 = Number(parts[6]);
    }
    if (parts[7] !== undefined && parts[7] !== '' && Number.isFinite(Number(parts[7]))) {
      row.t3 = Number(parts[7]);
    }
    if (parts[8] !== undefined && parts[8] !== '' && Number.isFinite(Number(parts[8]))) {
      row.fluidDensity = Number(parts[8]);
    }
    rows.push(row);
  }

  return rows;
}

/**
 * Calculates annotation patches for modified restraint rows (e.g. tag or restraint type changed).
 */
export function computeRestraintPatches(
  annotations: PdfAnnotation[],
  restraintRows: PipelineRestraintRow[],
  dirtyCells: Record<string, boolean>,
): Array<{ id: string; patch: Partial<PdfAnnotation> }> {
  const patches: Array<{ id: string; patch: Partial<PdfAnnotation> }> = [];

  for (const row of restraintRows) {
    const isDirty =
      dirtyCells[`restraints:${row.nodeNumber}:nodeName`] ||
      dirtyCells[`restraints:${row.nodeNumber}:restraintType`];

    if (!isDirty) continue;

    const ann = annotations.find(
      (a) => a.id === `support-${row.nodeNumber}` || (a.data?.text && String(a.data.text).includes(row.nodeName)),
    );

    if (ann) {
      patches.push({
        id: ann.id,
        patch: {
          data: {
            ...ann.data,
            supportTag: row.nodeName,
            supportType: row.restraintType,
            text: row.nodeName,
          },
        },
      });
    }
  }

  return patches;
}

/**
 * Parses TSV clipboard string into typed coordinate rows.
 * Supports both 4-column (Node, X, Y, Z) and 5-column (Branch, Node, X, Y, Z) TSVs.
 */
export function parseCoordinateTsv(tsvText: string): Partial<PipelineCoordinateRow>[] {
  const lines = tsvText.trim().split(/\r?\n/);
  const rows: Partial<PipelineCoordinateRow>[] = [];

  for (const line of lines) {
    const parts = line.split('\t').map((p) => p.trim());
    if (parts.length < 4) continue;

    let branchName: string | undefined;
    let nodeNumber: number;
    let x: number;
    let y: number;
    let z: number;

    if (Number.isFinite(Number(parts[0]))) {
      // 4-column format: Node, X, Y, Z
      nodeNumber = Number(parts[0]);
      x = Number(parts[1]);
      y = Number(parts[2]);
      z = Number(parts[3]);
    } else if (parts.length >= 5 && Number.isFinite(Number(parts[1]))) {
      // 5-column format: Branch, Node, X, Y, Z
      branchName = parts[0];
      nodeNumber = Number(parts[1]);
      x = Number(parts[2]);
      y = Number(parts[3]);
      z = Number(parts[4]);
    } else {
      // Header row or non-numeric line
      continue;
    }

    if (Number.isFinite(nodeNumber) && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      rows.push({
        ...(branchName ? { branchName } : {}),
        nodeNumber,
        x,
        y,
        z,
      });
    }
  }

  return rows;
}
