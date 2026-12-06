import type { AnnotationData, PdfAnnotation, Point2D, Rect } from './types';
import {
  computeRectFromPagePoints,
  getAnnotationPagePoints,
  resolveAnnotationPointsSpace,
} from './pointsSpace';

export type DimensionUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft';

export interface ScaleCalibration {
  scaleRatio: number; // e.g. 100 for 1:100 scale (1 mm on sheet = 100 mm real world)
  unit: DimensionUnit;
  precision: number;
}

export function isUsableScaleCalibration(value:ScaleCalibration|undefined):value is ScaleCalibration {
  return Boolean(value&&Number.isFinite(value.scaleRatio)&&value.scaleRatio>0
    && ['mm','cm','m','in','ft'].includes(value.unit)&&Number.isInteger(value.precision)
    && value.precision>=0&&value.precision<=20);
}

export const DEFAULT_SCALE_CALIBRATION: ScaleCalibration = {
  scaleRatio: 100,
  unit: 'mm',
  precision: 0,
};

export const STANDARD_CALIBRATION_PRESETS: Array<{
  label: string;
  scaleRatio: number;
  unit: DimensionUnit;
  precision: number;
}> = [
  { label: '1:1 (Full Scale)', scaleRatio: 1, unit: 'mm', precision: 1 },
  { label: '1:10 (Detail Section)', scaleRatio: 10, unit: 'mm', precision: 1 },
  { label: '1:20 (Section)', scaleRatio: 20, unit: 'mm', precision: 0 },
  { label: '1:50 (Piping / Structural)', scaleRatio: 50, unit: 'mm', precision: 0 },
  { label: '1:100 (Standard CAD Sheet)', scaleRatio: 100, unit: 'mm', precision: 0 },
  { label: '1:200 (Site Layout)', scaleRatio: 200, unit: 'mm', precision: 0 },
  { label: '1:500 (Civil / Plot Plan)', scaleRatio: 500, unit: 'm', precision: 1 },
  { label: '1/4" = 1\'-0" (Architectural 1:48)', scaleRatio: 48, unit: 'ft', precision: 1 },
  { label: '1/8" = 1\'-0" (Architectural 1:96)', scaleRatio: 96, unit: 'ft', precision: 1 },
];

/**
 * Calculates real-world dimension length in specified units from two PDF points.
 * Standard PDF points: 72 points = 1 inch = 25.4 millimeters.
 */
export function computeRealWorldDistance(
  p1: Point2D,
  p2: Point2D,
  calibration: ScaleCalibration = DEFAULT_SCALE_CALIBRATION,
): number {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const distPt = Math.hypot(dx, dy);

  // Convert points (1/72 in) to millimeters
  const sheetMm = (distPt / 72) * 25.4;
  const realWorldMm = sheetMm * calibration.scaleRatio;

  switch (calibration.unit) {
    case 'mm':
      return realWorldMm;
    case 'cm':
      return realWorldMm / 10;
    case 'm':
      return realWorldMm / 1000;
    case 'in':
      return realWorldMm / 25.4;
    case 'ft':
      return realWorldMm / 304.8;
    default:
      return realWorldMm;
  }
}

/**
 * Formats dimension distance into an engineering label string (e.g. "2200 mm", "4.5 m").
 */
export function formatDimensionLabel(
  p1: Point2D,
  p2: Point2D,
  calibration: ScaleCalibration = DEFAULT_SCALE_CALIBRATION,
): string {
  const val = computeRealWorldDistance(p1, p2, calibration);
  const rounded = Number(val.toFixed(calibration.precision));
  return `${rounded.toLocaleString()} ${calibration.unit}`;
}

/**
 * Calibrates scale ratio from a known real-world distance between two measured points.
 */
export function calibrateScaleFromPoints(
  p1: Point2D,
  p2: Point2D,
  knownRealWorldDistance: number,
  unit: DimensionUnit,
): ScaleCalibration {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const distPt = Math.hypot(dx, dy);
  const sheetMm = (distPt / 72) * 25.4;

  let knownMm = knownRealWorldDistance;
  if (unit === 'cm') knownMm = knownRealWorldDistance * 10;
  else if (unit === 'm') knownMm = knownRealWorldDistance * 1000;
  else if (unit === 'in') knownMm = knownRealWorldDistance * 25.4;
  else if (unit === 'ft') knownMm = knownRealWorldDistance * 304.8;

  const scaleRatio = sheetMm > 0 ? Math.round(knownMm / sheetMm) : 100;
  return {
    scaleRatio: Math.max(1, scaleRatio),
    unit,
    precision: unit === 'm' || unit === 'ft' ? 2 : 0,
  };
}

/**
 * Computes real-world area from polygon vertices in PDF points using the Shoelace formula.
 */
export function computePolygonArea(
  vertices: Point2D[],
  calibration: ScaleCalibration = DEFAULT_SCALE_CALIBRATION,
): number {
  const n = vertices.length;
  if (n < 3) return 0;

  let shoelace = 0;
  // Translation-invariant accumulation avoids subtracting huge absolute
  // coordinate products for small polygons far from the drawing origin.
  const origin=vertices[0];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    shoelace += (vertices[i].x-origin.x)*(vertices[j].y-origin.y) - (vertices[j].x-origin.x)*(vertices[i].y-origin.y);
  }
  const areaPts = Math.abs(shoelace) / 2;

  // Linear scaling factor: 1 pt on sheet -> real world mm
  const mmPerPt = (25.4 / 72) * calibration.scaleRatio;
  const areaMm2 = areaPts * mmPerPt * mmPerPt;

  switch (calibration.unit) {
    case 'mm':
      return areaMm2;
    case 'cm':
      return areaMm2 / 100;
    case 'm':
      return areaMm2 / 1_000_000;
    case 'in':
      return areaMm2 / (25.4 * 25.4);
    case 'ft':
      return areaMm2 / (304.8 * 304.8);
    default:
      return areaMm2 / 1_000_000;
  }
}

/**
 * Computes polygon visual centroid for positioning measurement badges.
 */
export function computeCentroid(vertices: Point2D[]): Point2D {
  const n = vertices.length;
  if (n === 0) return { x: 0, y: 0 };
  if (n === 1) return { ...vertices[0] };
  if (n === 2) return { x: (vertices[0].x + vertices[1].x) / 2, y: (vertices[0].y + vertices[1].y) / 2 };

  let shoelace = 0;
  let cx = 0;
  let cy = 0;

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const factor = vertices[i].x * vertices[j].y - vertices[j].x * vertices[i].y;
    shoelace += factor;
    cx += (vertices[i].x + vertices[j].x) * factor;
    cy += (vertices[i].y + vertices[j].y) * factor;
  }

  const area = shoelace / 2;
  if (Math.abs(area) < 1e-4) {
    // Degenerate collinear polygon, return average
    const avgX = vertices.reduce((sum, v) => sum + v.x, 0) / n;
    const avgY = vertices.reduce((sum, v) => sum + v.y, 0) / n;
    return { x: avgX, y: avgY };
  }

  return {
    x: cx / (6 * area),
    y: cy / (6 * area),
  };
}

/**
 * Formats area into a human-readable engineering takeoff badge (e.g. "45.2 m²", "1,250 sq ft").
 */
export function formatAreaLabel(
  area: number,
  unit: DimensionUnit,
  precision?: number,
): string {
  const defaultPrec = unit === 'm' || unit === 'ft' ? 1 : 0;
  const prec = precision !== undefined ? precision : defaultPrec;
  const rounded = Number(area.toFixed(prec));

  let unitSuffix = 'm²';
  if (unit === 'mm') unitSuffix = 'mm²';
  else if (unit === 'cm') unitSuffix = 'cm²';
  else if (unit === 'in') unitSuffix = 'sq in';
  else if (unit === 'ft') unitSuffix = 'sq ft';

  return `${rounded.toLocaleString()} ${unitSuffix}`;
}

function roundCoord(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Resolves the authoritative calibration for an annotation on a page.
 * When `pageCalibration` is explicitly calibrated in the store, it governs all
 * 2D labels, MTO, Coordinates, and 3D simultaneously. Otherwise falls back to
 * per-annotation calibration fields (preserving isolated unit tests) and defaults.
 */
export function resolveEffectiveCalibration(
  pageCalibration?: ScaleCalibration,
  annotationData?: Pick<AnnotationData, 'dimensionScale' | 'dimensionUnit' | 'dimensionPrecision'>,
  fallbackDefaults: ScaleCalibration = DEFAULT_SCALE_CALIBRATION,
): ScaleCalibration {
  if (pageCalibration && pageCalibration.scaleRatio > 0) {
    return pageCalibration;
  }

  return {
    scaleRatio:
      typeof annotationData?.dimensionScale === 'number' && annotationData.dimensionScale > 0
        ? annotationData.dimensionScale
        : fallbackDefaults.scaleRatio,
    unit: annotationData?.dimensionUnit ?? fallbackDefaults.unit,
    precision:
      typeof annotationData?.dimensionPrecision === 'number'
        ? annotationData.dimensionPrecision
        : fallbackDefaults.precision,
  };
}

export function resolvePageDisplayCalibration(
  pageCalibration: ScaleCalibration | undefined,
  annotations: PdfAnnotation[],
  pageNumber: number,
  fallbackDefaults: ScaleCalibration = DEFAULT_SCALE_CALIBRATION,
): ScaleCalibration {
  if (pageCalibration && pageCalibration.scaleRatio > 0) {
    return pageCalibration;
  }
  const measurableAnn = annotations.find(
    (ann) =>
      ann.pageNumber === pageNumber &&
      typeof ann.data?.dimensionScale === 'number' &&
      ann.data.dimensionScale > 0,
  );
  return resolveEffectiveCalibration(pageCalibration, measurableAnn?.data, fallbackDefaults);
}

export function scalePointAroundAnchor(pt: Point2D, anchor: Point2D, factor: number): Point2D {
  return {
    x: roundCoord(anchor.x + (pt.x - anchor.x) * factor),
    y: roundCoord(anchor.y + (pt.y - anchor.y) * factor),
  };
}

function scaleFlatPointsAroundAnchor(flatPts: number[], anchor: Point2D, factor: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < flatPts.length; i += 2) {
    const scaled = scalePointAroundAnchor({ x: flatPts[i], y: flatPts[i + 1] }, anchor, factor);
    out.push(scaled.x, scaled.y);
  }
  return out;
}

function shouldSyncAnnotationCalibrationFields(annotation: PdfAnnotation): boolean {
  return (
    annotation.type === 'perimeter-takeoff' ||
    annotation.type === 'area-takeoff' ||
    annotation.data?.isPipeRun === true ||
    annotation.data?.isDimension === true ||
    annotation.data?.isAreaTakeoff === true ||
    typeof annotation.data?.dimensionScale === 'number'
  );
}

/**
 * Rescales an annotation's sheet geometry by `oldScaleRatio / newScaleRatio` around `anchor`
 * and updates its calibration metadata so real-world dimensions stay invariant when sheet scale changes.
 */
export function rescaleAnnotationForScaleChange(
  annotation: PdfAnnotation,
  oldScaleRatio: number,
  newScaleRatio: number,
  anchor: Point2D,
  nextCal: ScaleCalibration,
  rescaleGeometry: boolean = true,
): Partial<PdfAnnotation> | null {
  if (annotation.data.nativeLineIntent === 'geometry' || annotation.data.nativeLineIntent === 'native-measurement') {
    return null;
  }
  const safeOld = oldScaleRatio > 0 ? oldScaleRatio : 100;
  const safeNew = newScaleRatio > 0 ? newScaleRatio : 100;
  const factor = rescaleGeometry ? safeOld / safeNew : 1;
  const geometryChanged = rescaleGeometry && Math.abs(factor - 1) > 1e-6;
  const syncCal = shouldSyncAnnotationCalibrationFields(annotation);

  if (!geometryChanged && !syncCal) {
    return null;
  }

  const nextData: AnnotationData = {
    ...annotation.data,
    ...(syncCal
      ? {
          dimensionScale: nextCal.scaleRatio,
          dimensionUnit: nextCal.unit,
          dimensionPrecision: nextCal.precision,
        }
      : {}),
  };

  if (!geometryChanged) {
    return { data: nextData };
  }

  // 1. Ink strokes (paths)
  if (annotation.type === 'ink' && Array.isArray(annotation.data?.paths) && annotation.data.paths.length > 0) {
    const nextPaths: number[][] = [];
    const allPts: number[] = [];
    for (const path of annotation.data.paths) {
      const scaled = scaleFlatPointsAroundAnchor(path, anchor, factor);
      nextPaths.push(scaled);
      allPts.push(...scaled);
    }
    const nextRect = allPts.length >= 2 ? computeRectFromPagePoints(allPts, 4) : annotation.rect;
    return {
      rect: nextRect,
      data: {
        ...nextData,
        paths: nextPaths,
      },
    };
  }

  // 2. Dimension caliper with explicit p1 / p2
  if (annotation.data?.p1 && annotation.data?.p2) {
    const p1 = scalePointAroundAnchor(annotation.data.p1, anchor, factor);
    const p2 = scalePointAroundAnchor(annotation.data.p2, anchor, factor);
    const nextRect = computeRectFromPagePoints([p1.x, p1.y, p2.x, p2.y], 8);
    return {
      rect: nextRect,
      data: {
        ...nextData,
        p1,
        p2,
        ...(Array.isArray(annotation.data?.points) && annotation.data.points.length >= 4
          ? {
              points:
                resolveAnnotationPointsSpace(annotation) === 'page'
                  ? [p1.x, p1.y, p2.x, p2.y]
                  : [
                      roundCoord(p1.x - nextRect.x),
                      roundCoord(p1.y - nextRect.y),
                      roundCoord(p2.x - nextRect.x),
                      roundCoord(p2.y - nextRect.y),
                    ],
            }
          : {}),
      },
    };
  }

  // 3. Linear / polygonal / polyline annotations with data.points
  const pagePoints = getAnnotationPagePoints(annotation);
  if (pagePoints.length >= 4) {
    const scaledPagePts = scaleFlatPointsAroundAnchor(pagePoints, anchor, factor);
    const space = resolveAnnotationPointsSpace(annotation);
    const nextRect = computeRectFromPagePoints(scaledPagePts, 8);
    const nextPoints =
      space === 'page'
        ? scaledPagePts
        : scaledPagePts.map((val, idx) =>
            roundCoord(val - (idx % 2 === 0 ? nextRect.x : nextRect.y)),
          );
    return {
      rect: nextRect,
      data: {
        ...nextData,
        points: nextPoints,
        coordinateSpace: space,
      },
    };
  }

  // 4. Lines / arrows without data.points (matches LineNode horizontal centerline fallback)
  if (annotation.type === 'line' || annotation.type === 'arrow' || annotation.type === 'perimeter-takeoff') {
    const midY = annotation.rect.y + annotation.rect.height / 2;
    const scaled = scaleFlatPointsAroundAnchor(
      [annotation.rect.x, midY, annotation.rect.x + annotation.rect.width, midY],
      anchor,
      factor,
    );
    const nextRect = computeRectFromPagePoints(scaled, 8);
    return {
      rect: nextRect,
      data: {
        ...nextData,
        points: [
          roundCoord(scaled[0] - nextRect.x),
          roundCoord(scaled[1] - nextRect.y),
          roundCoord(scaled[2] - nextRect.x),
          roundCoord(scaled[3] - nextRect.y),
        ],
        coordinateSpace: 'rect-local',
      },
    };
  }

  // 5. Callouts (preserve leader anchor & knee)
  if (annotation.type === 'callout') {
    const tl = scalePointAroundAnchor({ x: annotation.rect.x, y: annotation.rect.y }, anchor, factor);
    const nextRect: Rect = {
      x: tl.x,
      y: tl.y,
      width: Math.max(24, roundCoord(annotation.rect.width * factor)),
      height: Math.max(16, roundCoord(annotation.rect.height * factor)),
    };
    const nextAnchor = annotation.data.anchor
      ? scalePointAroundAnchor(annotation.data.anchor, anchor, factor)
      : undefined;
    const nextKnee = annotation.data.knee
      ? scalePointAroundAnchor(annotation.data.knee, anchor, factor)
      : annotation.data.knee;
    const nextLeaders = Array.isArray(annotation.data.leaders)
      ? annotation.data.leaders.map((leader) => ({
          ...leader,
          anchor: scalePointAroundAnchor(leader.anchor, anchor, factor),
          ...(leader.knee ? { knee: scalePointAroundAnchor(leader.knee, anchor, factor) } : {}),
        }))
      : undefined;
    return {
      rect: nextRect,
      data: {
        ...nextData,
        ...(nextAnchor ? { anchor: nextAnchor } : {}),
        ...(nextKnee !== undefined ? { knee: nextKnee } : {}),
        ...(nextLeaders ? { leaders: nextLeaders } : {}),
      },
    };
  }

  // 6. Inline piping symbols (supports/valves) & generic box shapes: scale center cleanly
  const isPipingIcon = annotation.type === 'piping-support' || annotation.type === 'piping-valve';
  if (isPipingIcon) {
    const cx = annotation.rect.x + annotation.rect.width / 2;
    const cy = annotation.rect.y + annotation.rect.height / 2;
    const scaledCenter = scalePointAroundAnchor({ x: cx, y: cy }, anchor, factor);
    const w = Math.max(10, Math.min(36, roundCoord(annotation.rect.width * factor)));
    const h = Math.max(10, Math.min(36, roundCoord(annotation.rect.height * factor)));
    return {
      rect: {
        x: roundCoord(scaledCenter.x - w / 2),
        y: roundCoord(scaledCenter.y - h / 2),
        width: w,
        height: h,
      },
      data: nextData,
    };
  }

  const tl = scalePointAroundAnchor({ x: annotation.rect.x, y: annotation.rect.y }, anchor, factor);
  return {
    rect: {
      x: tl.x,
      y: tl.y,
      width: Math.max(4, roundCoord(annotation.rect.width * factor)),
      height: Math.max(4, roundCoord(annotation.rect.height * factor)),
    },
    data: nextData,
  };
}

/**
 * Generates atomic `updateManyAnnotations` patches for one page or all pages
 * when page scale calibration changes.
 */
export function buildPageScaleUpdatePatches(
  annotations: PdfAnnotation[],
  targetPage: number | 'all',
  getOldScaleRatio: (pageNumber: number, annotation?: PdfAnnotation) => number,
  nextCal: ScaleCalibration,
  getAnchorForPage: (pageNumber: number) => Point2D,
  rescaleGeometry: boolean,
): Array<{ id: string; data: Partial<PdfAnnotation> }> {
  const updates: Array<{ id: string; data: Partial<PdfAnnotation> }> = [];

  for (const ann of annotations) {
    if (targetPage !== 'all' && ann.pageNumber !== targetPage) continue;
    const oldScale = getOldScaleRatio(ann.pageNumber, ann);
    const anchor = getAnchorForPage(ann.pageNumber);
    const patch = rescaleAnnotationForScaleChange(
      ann,
      oldScale,
      nextCal.scaleRatio,
      anchor,
      nextCal,
      rescaleGeometry,
    );
    if (patch) {
      updates.push({ id: ann.id, data: patch });
    }
  }

  return updates;
}

