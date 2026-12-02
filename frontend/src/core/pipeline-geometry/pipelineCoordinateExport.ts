/**
 * Pipeline Coordinate Exporter for XML Builder (CAESAR II / XML CII).
 *
 * Transforms 2D PDF drawing lines, calipers, and multi-segment pipe runs into
 * the exact TSV format required by XML_Compare_Utilities > Utilities > XML Builder > Coordinates:
 *
 *   BranchName\tNodeNumber\tX\tY\tZ
 *
 * Pure TypeScript domain implementation (INV-4 compliant).
 */

import type { PdfAnnotation, Point2D } from '../annotations/types';
import { getAnnotationPageVertices } from '../annotations/pointsSpace';
import { getLineMeasurementKind } from '../annotations/lineMeasurement';
import {
  resolveEffectiveCalibration,
  type ScaleCalibration,
} from '../annotations/calibration';
import {
  DEFAULT_PIPELINE_EXPORT_OPTIONS,
  type PipelineCoordinateExportOptions,
  type PipelineCoordinateRow,
  type PipelineRoutingMode,
} from './types';

const SQRT3 = Math.sqrt(3);
const ISO_AXIS_SNAP_RAD = (12 * Math.PI) / 180; // ±12° snap around ±30° / ±150° CAD axes

/**
 * Converts PDF points (1/72 inch) to real-world millimeters based on drawing scale ratio.
 */
export function pdfPointsToRealMm(pt: number, scaleRatio: number): number {
  return (pt / 72) * 25.4 * scaleRatio;
}

function pdfYToExportMm(
  pdfY: number,
  scaleRatio: number,
  opts: Pick<PipelineCoordinateExportOptions, 'invertYAxis' | 'origin'>,
  pageHeightPt: number | undefined,
): number {
  const originY = opts.origin?.y ?? 0;
  if (!opts.invertYAxis) {
    return pdfPointsToRealMm(pdfY, scaleRatio) - originY;
  }
  const yMm =
    pageHeightPt !== undefined && pageHeightPt > 0 && Number.isFinite(pageHeightPt)
      ? pdfPointsToRealMm(pageHeightPt - pdfY, scaleRatio)
      : -pdfPointsToRealMm(pdfY, scaleRatio);
  return yMm - originY;
}

export function isPipeEligibleAnnotation(
  ann: PdfAnnotation,
  includeUnmarkedLines: boolean = false,
): boolean {
  if (ann.type !== 'line' && ann.type !== 'arrow' && ann.type !== 'perimeter-takeoff') {
    return false;
  }

  // Respect native PDF geometry / dimension caliper markers from lineMeasurement.ts
  if (ann.data?.nativeLineIntent === 'geometry' || ann.data?.nativeLineIntent === 'native-measurement') {
    return false;
  }

  if (ann.data?.isDimension === true && ann.data?.isPipeRun !== true) {
    return false;
  }

  const isImported = Boolean(ann.data?.importedFromPdfVector || ann.data?.importedFromRasterTrace);
  if (isImported && !includeUnmarkedLines && !getLineMeasurementKind(ann)) {
    return false;
  }

  return true;
}

function angleDiffRad(a: number, b: number): number {
  let diff = Math.abs(a - b);
  if (diff > Math.PI) diff = 2 * Math.PI - diff;
  return diff;
}

/**
 * Extracts coordinate rows from drawing annotations (lines, arrows, pipe runs).
 */
export function extractPipelineCoordinates(
  annotations: PdfAnnotation[],
  getCalibration: (page: number) => ScaleCalibration | undefined = () => undefined,
  options?: PipelineCoordinateExportOptions,
): PipelineCoordinateRow[] {
  const opts = {
    ...DEFAULT_PIPELINE_EXPORT_OPTIONS,
    ...options,
  };

  const rows: PipelineCoordinateRow[] = [];
  let currentNode = opts.startNodeNumber;

  for (const ann of annotations) {
    if (!isPipeEligibleAnnotation(ann, opts.includeUnmarkedLines)) {
      continue;
    }

    const cal = resolveEffectiveCalibration(getCalibration(ann.pageNumber), ann.data);
    const scaleRatio = cal.scaleRatio;
    const pageHeightPt = opts.getPageHeightPt?.(ann.pageNumber) ?? opts.pageHeightPt;
    const branch =
      (ann.data?.branchName as string) ||
      (ann.data?.text as string) ||
      (ann.data?.cadLayerName as string) ||
      opts.branchName;
    const annStartNode =
      typeof ann.data?.startNodeNumber === 'number' && Number.isFinite(ann.data.startNodeNumber)
        ? Math.max(currentNode, ann.data.startNodeNumber)
        : currentNode;
    currentNode = annStartNode;
    const customElevation = typeof ann.data?.elevationZ === 'number' ? ann.data.elevationZ : opts.defaultElevationZ;
    const customNodeElevations = ann.data?.nodeElevations as Record<number, number> | undefined;
    const annRoutingMode: PipelineRoutingMode =
      ann.data?.routingMode === 'plan' || ann.data?.routingMode === 'isometric'
        ? ann.data.routingMode
        : opts.routingMode;

    // Resolve linear vertices: explicit vertices or fallback horizontal centerline matching LineNode.tsx
    const rawVertices = getAnnotationPageVertices(ann);
    const vertices: Point2D[] =
      rawVertices.length >= 2
        ? rawVertices
        : [
            { x: ann.rect.x, y: ann.rect.y + ann.rect.height / 2 },
            { x: ann.rect.x + ann.rect.width, y: ann.rect.y + ann.rect.height / 2 },
          ];

    const intermediateCoords: Array<{ x: number; y: number; z: number; pdfPoint: Point2D }> = [];

    if (annRoutingMode === 'isometric') {
      // Isometric 3D routing aligned with gridMath.ts (CursorPolarTrackingHud) & Piping3DViewer triad:
      //   +30° CAD (dx > 0, dy < 0) = +East (+X)
      //   +150° CAD (dx < 0, dy < 0) = +North (+Y)
      //   +90° CAD (dy < 0) = +Elevation (+Z)
      let curX = pdfPointsToRealMm(vertices[0].x, scaleRatio) - (opts.origin?.x ?? 0);
      let curY = pdfYToExportMm(vertices[0].y, scaleRatio, opts, pageHeightPt);
      let curZ = customElevation;

      for (let i = 0; i < vertices.length; i++) {
        const nodeNo = currentNode + i * opts.nodeIncrement;
        if (i > 0) {
          const prevV = vertices[i - 1];
          const v = vertices[i];
          const dx = v.x - prevV.x;
          const dy = v.y - prevV.y;
          const distPt = Math.hypot(dx, dy);
          const distMm = pdfPointsToRealMm(distPt, scaleRatio);
          const screenAngle = Math.atan2(dy, dx); // dy > 0 is down in PDF
          const isVertical = Math.abs(Math.abs(screenAngle) - Math.PI / 2) < Math.PI / 7;

          if (isVertical) {
            curZ += dy < 0 ? distMm : -distMm;
          } else {
            const cadAngle = Math.atan2(-dy, dx); // +Y up in CAD
            if (angleDiffRad(cadAngle, Math.PI / 6) <= ISO_AXIS_SNAP_RAD) {
              curX += distMm; // +30° CAD = ISO East (+X)
            } else if (angleDiffRad(cadAngle, (-5 * Math.PI) / 6) <= ISO_AXIS_SNAP_RAD) {
              curX -= distMm; // -150° CAD = ISO West (-X)
            } else if (angleDiffRad(cadAngle, (5 * Math.PI) / 6) <= ISO_AXIS_SNAP_RAD) {
              curY += distMm; // +150° CAD = ISO North (+Y)
            } else if (angleDiffRad(cadAngle, -Math.PI / 6) <= ISO_AXIS_SNAP_RAD) {
              curY -= distMm; // -30° CAD = ISO South (-Y)
            } else {
              // Continuous inverse isometric horizontal projection (no 90° discontinuity at dy=0)
              const rawEastPt = dx / SQRT3 - dy;
              const rawNorthPt = -dx / SQRT3 - dy;
              const rawNorm = Math.hypot(rawEastPt, rawNorthPt);
              if (opts.isometricLengthMode === 'axonometric') {
                curX += pdfPointsToRealMm(rawEastPt, scaleRatio);
                curY += pdfPointsToRealMm(rawNorthPt, scaleRatio);
              } else if (rawNorm > 1e-6) {
                curX += (rawEastPt / rawNorm) * distMm;
                curY += (rawNorthPt / rawNorm) * distMm;
              }
            }
          }
        }

        const zOverride =
          opts.nodeElevations?.[nodeNo] ??
          customNodeElevations?.[nodeNo] ??
          customNodeElevations?.[i] ??
          curZ;
        curZ = zOverride;
        intermediateCoords.push({
          x: Math.round(curX),
          y: Math.round(curY),
          z: Math.round(curZ),
          pdfPoint: {
            x: Math.round(vertices[i].x * 10) / 10,
            y: Math.round(vertices[i].y * 10) / 10,
          },
        });
      }
    } else {
      // Plan 2D routing: maps to horizontal (X, Y) plane with explicit node/line elevations
      for (let i = 0; i < vertices.length; i++) {
        const v = vertices[i];
        const nodeNo = currentNode + i * opts.nodeIncrement;
        const realX = pdfPointsToRealMm(v.x, scaleRatio) - (opts.origin?.x ?? 0);
        const realY = pdfYToExportMm(v.y, scaleRatio, opts, pageHeightPt);
        const nodeZ =
          opts.nodeElevations?.[nodeNo] ??
          customNodeElevations?.[nodeNo] ??
          customNodeElevations?.[i] ??
          customElevation;

        intermediateCoords.push({
          x: Math.round(realX),
          y: Math.round(realY),
          z: Math.round(nodeZ),
          pdfPoint: {
            x: Math.round(v.x * 10) / 10,
            y: Math.round(v.y * 10) / 10,
          },
        });
      }
    }

    // Build coordinate rows with segment cut lengths computed directly from exported coordinates
    // so Coordinate Table deltas and 3D cut lengths always match identically.
    for (let i = 0; i < intermediateCoords.length; i++) {
      const coord = intermediateCoords[i];
      let lengthToNextMm: number | undefined;
      if (i < intermediateCoords.length - 1) {
        const nextCoord = intermediateCoords[i + 1];
        lengthToNextMm = Math.round(
          Math.hypot(nextCoord.x - coord.x, nextCoord.y - coord.y, nextCoord.z - coord.z),
        );
      }

      rows.push({
        branchName: branch,
        nodeNumber: currentNode,
        x: coord.x,
        y: coord.y,
        z: coord.z,
        pageNumber: ann.pageNumber,
        annotationId: ann.id,
        segmentIndex: i,
        lengthToNextMm,
        pdfPoint: coord.pdfPoint,
      });

      currentNode += opts.nodeIncrement;
    }
  }

  return rows;
}

/**
 * Generates TSV text matching XML Builder > Coordinates format:
 *   BranchName\tNodeNumber\tX\tY\tZ
 *
 * Directly pasteable into https://reallakshman19.github.io/XML_Compare_Utilities/ > Utilities > XML Builder.
 */
export function generateXmlBuilderCoordinateTsv(rows: PipelineCoordinateRow[]): string {
  const header = 'BranchName\tNodeNumber\tX\tY\tZ';
  const lines = [header];

  for (const r of rows) {
    lines.push(`${r.branchName}\t${r.nodeNumber}\t${r.x}\t${r.y}\t${r.z}`);
  }

  return lines.join('\n');
}

/**
 * Generates detailed CSV with segment lengths and page metadata.
 */
export function generatePipelineCoordinateCsv(rows: PipelineCoordinateRow[]): string {
  const headers = ['BranchName', 'NodeNumber', 'X_mm', 'Y_mm', 'Z_mm', 'LengthToNext_mm', 'Page', 'AnnotationId'];
  const lines = [headers.join(',')];

  for (const r of rows) {
    const lenStr = typeof r.lengthToNextMm === 'number' ? r.lengthToNextMm : '-';
    lines.push([
      `"${r.branchName}"`,
      r.nodeNumber,
      r.x,
      r.y,
      r.z,
      lenStr,
      r.pageNumber,
      `"${r.annotationId}"`,
    ].join(','));
  }

  return lines.join('\r\n');
}
