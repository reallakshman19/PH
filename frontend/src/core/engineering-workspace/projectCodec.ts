import type { AnnotationData, PdfAnnotation, ScaleCalibration } from '@/core/annotations/types';

import {
  parseRecognitionGroupsWithWarnings,
  parseSourceRegionsWithWarnings,
  type RecognitionGroup,
  type SourceRegion,
} from './sourceRegions';

export const ENGINEERING_PROJECT_BYTE_LIMIT = 16_777_216;
const MAX_ITEMS = 60_000;
const MAX_COORDINATES = 600_000;
const supportedTypes = new Set(['line','arrow','perimeter-takeoff','area-takeoff','shape-rect','shape-ellipse','shape-polygon','textbox']);
const numeric = ['borderWidth','opacity','dimensionScale','dimensionPrecision','startNodeNumber','nodeIncrement','elevationZ','boreMm',
  'outerDiameterMm','wallThickness','pipingP1','t1','t2','t3','fluidDensity','fontSize','x1','y1','x2','y2','width','height','nominalSizeMm'];
const strings = ['borderColor','backgroundColor','borderStyle','dimensionUnit','dimensionText','branchName','routingMode','pipingClass',
  'materialName','lineStartCap','lineEndCap','coordinateSpace','cadLayerName','cadSourcePathId','text','content','fontFamily','textColor','systemType','nominalSize'];
const flags = ['isDimension','isPipeRun','isAreaTakeoff','importedFromPdfVector','importedFromRasterTrace','locked'];
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const bounded = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 1e9;
const label = (x: unknown, max = 160): x is string => typeof x === 'string' && x.length > 0 && x.length <= max;
const positiveInt = (x: unknown) => bounded(x) && Number.isInteger(x) && x > 0;
const validUnit = (x: unknown) => typeof x === 'string' && ['mm','cm','m','in','ft'].includes(x);
const invalid = () => new Error('Invalid or unsupported Canvas/MTO project geometry.');

export type EngineeringOrigin = 'vector' | 'raster' | 'trace' | 'legacy-copy';
export type EngineeringObject = PdfAnnotation & { origin: EngineeringOrigin };
export type EngineeringData = {
  readonly objects: readonly EngineeringObject[];
  readonly calibrations: Readonly<Record<number, ScaleCalibration>>;
  readonly regions?: readonly SourceRegion[];
  readonly recognitionGroups?: readonly RecognitionGroup[];
};
export type EngineeringProjectV1 = EngineeringData & { version: 1; sourcePdfSha256: string };

export function isEngineeringType(type: string): boolean { return supportedTypes.has(type); }

export function selectLegacyEngineeringCandidates(annotations:readonly PdfAnnotation[]): PdfAnnotation[] {
  return annotations.filter(item=>isEngineeringType(item.type) &&
    (item.data.importedFromPdfVector===true || item.data.importedFromRasterTrace===true) &&
    !item.data.nativeSourceRef && !item.data.nativeAppearanceImported && !item.data.nativeOriginalName && !item.data.nativeInterop);
}

export function validateEngineeringCalibration(x: unknown): ScaleCalibration {
  if (!object(x) || !bounded(x.scaleRatio) || x.scaleRatio <= 0 || !validUnit(x.unit)
    || !bounded(x.precision) || !Number.isInteger(x.precision) || x.precision < 0 || x.precision > 6) throw invalid();
  return { scaleRatio:x.scaleRatio, unit:x.unit as ScaleCalibration['unit'], precision:x.precision };
}

function parseObject(x: unknown): EngineeringObject {
  if (!object(x) || !label(x.id) || !x.id.startsWith('eng-') || !positiveInt(x.pageNumber)
    || !label(x.type) || !supportedTypes.has(x.type) || !object(x.rect) || !object(x.data)
    || typeof x.createdAt !== 'number' || !Number.isSafeInteger(x.createdAt) || x.createdAt < 0
    || typeof x.updatedAt !== 'number' || !Number.isSafeInteger(x.updatedAt) || x.updatedAt < 0
    || (x.origin !== 'vector' && x.origin !== 'raster' && x.origin !== 'trace' && x.origin !== 'legacy-copy')) throw invalid();
  const { x: rx, y, width, height } = x.rect;
  if (!bounded(rx) || !bounded(y) || !bounded(width) || !bounded(height) || width < 0 || height < 0) throw invalid();
  const data: Record<string, unknown> = {};
  for (const key of numeric) if (Object.hasOwn(x.data, key) && x.data[key] !== undefined) {
    if (!bounded(x.data[key])) throw invalid();
    data[key] = x.data[key];
  }
  for (const key of strings) if (Object.hasOwn(x.data, key) && x.data[key] !== undefined) {
    if (typeof x.data[key] !== 'string' || x.data[key].length > 2048) throw invalid();
    data[key] = x.data[key];
  }
  for (const key of flags) if (Object.hasOwn(x.data, key) && x.data[key] !== undefined) {
    if (typeof x.data[key] !== 'boolean') throw invalid();
    data[key] = x.data[key];
  }
  if (data.dimensionScale !== undefined && Number(data.dimensionScale) <= 0) throw invalid();
  if (data.dimensionUnit !== undefined && !validUnit(data.dimensionUnit)) throw invalid();
  if (data.dimensionPrecision !== undefined && (!Number.isInteger(data.dimensionPrecision) || Number(data.dimensionPrecision) < 0 || Number(data.dimensionPrecision) > 6)) throw invalid();
  if (data.coordinateSpace !== undefined && data.coordinateSpace !== 'page' && data.coordinateSpace !== 'rect-local') throw invalid();
  if (data.routingMode !== undefined && data.routingMode !== 'plan' && data.routingMode !== 'isometric') throw invalid();
  for (const key of ['p1','p2']) {
    const pt = x.data[key];
    if (pt === undefined || (key === 'p1' && typeof pt === 'number')) continue;
    if (!object(pt) || !bounded(pt.x) || !bounded(pt.y)) throw invalid();
    data[key] = { x:pt.x, y:pt.y };
  }
  if (typeof x.data.p1 === 'number' && data.pipingP1 === undefined) {
    if (!bounded(x.data.p1)) throw invalid();
    data.pipingP1 = x.data.p1;
  }
  if (x.data.points !== undefined) {
    if (!Array.isArray(x.data.points) || x.data.points.length < 4 || x.data.points.length > 24_000 || x.data.points.length % 2
      || !x.data.points.every(bounded)) throw invalid();
    data.points = [...x.data.points];
  }
  if (x.type === 'perimeter-takeoff' && !data.points) throw invalid();
  if (x.data.nodeElevations !== undefined) {
    if (!object(x.data.nodeElevations)) throw invalid();
    const rows = Object.entries(x.data.nodeElevations);
    if (rows.length > 12_000 || rows.some(([k,v]) => !/^\d{1,9}$/.test(k) || !bounded(v))) throw invalid();
    data.nodeElevations = Object.fromEntries(rows);
  }
  return { id:x.id, type:x.type as PdfAnnotation['type'], pageNumber:x.pageNumber as number, origin:x.origin,
    rect:{ x:rx,y,width,height }, createdAt:x.createdAt, updatedAt:x.updatedAt, data:data as AnnotationData };
}

export function toEngineeringObject(annotation: PdfAnnotation, id: string, origin: EngineeringOrigin): EngineeringObject {
  return parseObject({ ...annotation, id, origin });
}

export function checkEngineeringBudget(objects: readonly EngineeringObject[]) {
  if (objects.length > MAX_ITEMS) throw new Error('Canvas/MTO object limit reached; use a smaller drawing region.');
  let points = 0;
  for (const item of objects) points += (item.data.points?.length ?? 0) + Object.keys(item.data.nodeElevations ?? {}).length;
  if (points > MAX_COORDINATES) throw new Error('Canvas/MTO geometry limit reached; use a smaller drawing region.');
}

export function checkEngineeringProjectSize(data:EngineeringData) {
  if (new TextEncoder().encode(JSON.stringify(data)).byteLength > ENGINEERING_PROJECT_BYTE_LIMIT - 1024) {
    throw new Error('Canvas/MTO data is too large for Save Project. Port a smaller drawing region.');
  }
}

export function parseEngineeringProject(raw: unknown, expectedHash?: string): EngineeringProjectV1 {
  if (!object(raw) || raw.version !== 1 || typeof raw.sourcePdfSha256 !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(raw.sourcePdfSha256)
    || raw.sourcePdfSha256 !== expectedHash || !Array.isArray(raw.objects) || raw.objects.length > MAX_ITEMS || !object(raw.calibrations)) {
    throw new Error('Canvas/MTO project source does not match the embedded PDF.');
  }
  const ids = new Set<string>();
  const objects = raw.objects.map(x => {
    const item = parseObject(x);
    if (ids.has(item.id)) throw invalid();
    ids.add(item.id);
    return item;
  });
  checkEngineeringBudget(objects);
  const calibrationRows = Object.entries(raw.calibrations);
  if (calibrationRows.length > 20_000 || calibrationRows.some(([p]) => !/^[1-9]\d{0,5}$/.test(p))) throw invalid();
  const parsedRegions = raw.regions === undefined ? undefined : parseSourceRegionsWithWarnings(raw.regions);
  const regions = parsedRegions?.regions;
  const regionIds = new Set((regions ?? []).map(r => r.id));
  const recognitionGroups = raw.recognitionGroups === undefined
    ? undefined
    : parseRecognitionGroupsWithWarnings(raw.recognitionGroups, regionIds).groups;
  return { version:1, sourcePdfSha256:raw.sourcePdfSha256, objects, ...(regions?.length ? {regions} : {}),
    ...(recognitionGroups?.length ? {recognitionGroups} : {}),
    calibrations: Object.fromEntries(calibrationRows.map(([p,value]) => [p,validateEngineeringCalibration(value)])) };
}
