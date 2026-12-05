import { fitPlanCalibration, type PlanWitness } from '@/core/scaled-plan/planCalibration';
import { isOcrRegionImageCleanup, type OcrRegionImageCleanup } from '@/core/ocr/ocrRegionModel';

// Coordinates are PDF.js page view-space points at scale 1, including intrinsic rotation.
export const REGION_VIEWS = ['unknown', 'plan', 'elevation', 'assembly-section', 'section', 'isometric', 'schematic'] as const;
export const REGION_SCALES = ['unknown', 'nts', 'scaled'] as const;
export const REGION_LINES = ['unknown', 'centerline', 'paired-outlines', 'hidden-line', 'drafting'] as const;
export const REGION_OCR_PROFILES = ['clean-text','low-contrast','ruled-table','equation'] as const;
export const REGION_PURPOSES = [
  'unknown', 'general-cad', 'piping', 'schematic', 'structural', 'equipment',
  'material-table', 'dimensions', 'coordinates', 'symbol-legend', 'symbol-example',
  'text-notes', 'drawing-metadata', 'mixed', 'exclusion',
] as const;
export const ENGINEERING_DISCIPLINES = [
  'unknown', 'piping', 'process', 'mechanical', 'structural', 'civil',
  'instrumentation', 'electrical', 'general',
] as const;
export const RECOGNITION_SOURCES = ['auto', 'native', 'raster', 'hybrid'] as const;
export const RECOGNITION_TARGETS = [
  'native-geometry', 'pipe-routes', 'fittings', 'supports', 'equipment', 'instruments',
  'process-links', 'signal-links', 'off-page-connectors', 'dimensions', 'coordinates',
  'material-items', 'symbols', 'text', 'tables', 'images',
] as const;
export const RECOGNITION_REPRESENTATIONS = ['auto', 'centerline', 'pipe-od', 'thick-line', 'mixed'] as const;
export const RECOGNITION_SCALE_BASES = ['unknown', 'nts', 'scaled', 'written-dimensions'] as const;
export const REGION_RELATIONSHIP_KINDS = [
  'dimensions', 'coordinates', 'material-schedule', 'legend', 'notes',
  'metadata', 'continuation', 'alternate-view', 'exclusion',
] as const;

export type SourceRegionOcrProfile = typeof REGION_OCR_PROFILES[number];
export type RegionPurpose = typeof REGION_PURPOSES[number];
export type EngineeringDiscipline = typeof ENGINEERING_DISCIPLINES[number];
export type RecognitionSource = typeof RECOGNITION_SOURCES[number];
export type RecognitionTarget = typeof RECOGNITION_TARGETS[number];
export type RecognitionRepresentation = typeof RECOGNITION_REPRESENTATIONS[number];
export type RecognitionScaleBasis = typeof RECOGNITION_SCALE_BASES[number];
export type RegionRelationshipKind = typeof REGION_RELATIONSHIP_KINDS[number];

export interface RegionPoint2D {
  x: number;
  y: number;
}

export interface RegionAdvancedSettings {
  tolerancePt?: number;
  joinSheetMm?: number;
  strokeWidthMode?: 'auto' | 'manual';
  thickStrokePt?: number;
  minPairWidthPt?: number;
  maxPairWidthPt?: number;
  layers?: readonly string[];
  isoAxes?: {
    x: RegionPoint2D;
    y: RegionPoint2D;
    z: RegionPoint2D;
  };
  modelOrigin?: {
    x?: number;
    y?: number;
    z?: number;
  };
  mmPerPt?: number;
  connectBranches?: boolean;
  recognizeFittings?: boolean;
  drafting?: 'separate' | 'include';
  strokeFocus?: 'auto' | 'all';
  schematicDashedSignals?: boolean;
  dimensionUnit?: 'mm' | 'cm' | 'm' | 'in';
}

export interface SymbolPortDefinition extends RegionPoint2D {
  id: string;
  orientation?: RegionPoint2D;
  connectionType?: 'process' | 'signal' | 'hydraulic' | 'mechanical' | 'electrical' | 'unknown';
  label?: string;
}

export interface SymbolOccurrenceRef {
  pathId: string;
  pageId?: string;
  pageNumber?: number;
  regionId?: string;
  interval?: { t0: number; t1: number };
}

export interface SymbolTemplateDefinition {
  id?: string;
  version?: number;
  name: string;
  componentType: string;
  portCount?: number;
  allowRotation?: boolean;
  allowReflection?: boolean;
  allowUniformScale?: boolean;
  normalizationTransform?: {
    origin: RegionPoint2D;
    scale: number;
  };
  ports?: readonly SymbolPortDefinition[];
  segments?: readonly { a: RegionPoint2D; b: RegionPoint2D }[];
  sourcePieceIds?: readonly string[];
  sourceOccurrenceRefs?: readonly SymbolOccurrenceRef[];
  sourceRegionId?: string;
}

export interface RegionRecognition {
  purpose: RegionPurpose;
  sectionCutConfirmed?: boolean;
  discipline?: EngineeringDiscipline;
  source?: RecognitionSource;
  targets?: RecognitionTarget[];
  representation?: RecognitionRepresentation;
  scaleBasis?: RecognitionScaleBasis;
  groupId?: string;
  relatedRegionIds?: string[];
  parentRegionId?: string;
  advanced?: RegionAdvancedSettings;
  symbolTemplate?: SymbolTemplateDefinition;
}

export interface RecognitionGroupRelation {
  id?: string;
  regionId: string;
  relationship: RegionRelationshipKind;
  targets?: readonly RecognitionTarget[];
  scopeRect?: SourceRegionRect;
  transform?: {
    offsetX: number;
    offsetY: number;
    scale?: number;
    rotationDeg?: number;
  };
}

export interface RecognitionGroup {
  id: string;
  name: string;
  primaryRegionIds: string[];
  relatedRegions: RecognitionGroupRelation[];
}

export const MAX_SOURCE_REGIONS = 1_000;
export const MAX_RECOGNITION_GROUPS = 500;
export type SourceRegionRect = { x: number; y: number; width: number; height: number };
export type SourceRegion = {
  id: string; pageNumber: number; pageId?: string; name: string; rect: SourceRegionRect;
  view: typeof REGION_VIEWS[number]; scale: typeof REGION_SCALES[number]; lines: typeof REGION_LINES[number];
  calibration?: SourceRegionCalibration;
  ocrProfile?: SourceRegionOcrProfile;
  imageCleanup?: OcrRegionImageCleanup;
  recognition?: RegionRecognition;
};

export type SourceRegionCalibration = readonly [PlanWitness,PlanWitness];

export function isScaledPlanRegion(region: Pick<SourceRegion, 'scale'|'view'>) {
  return region.scale==='scaled' && region.view==='plan';
}

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const coordinate = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1_000_000;
const member = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && values.some(item => item === value);

function parseWitness(raw: unknown): PlanWitness {
  if (!record(raw) || !Array.isArray(raw.span) || raw.span.length!==2 || typeof raw.printedMm!=='number') {
    throw new Error('Invalid printed dimension witness.');
  }
  const point=(value:unknown)=>{
    if(!record(value)||!coordinate(value.x)||!coordinate(value.y)) throw new Error('Invalid dimension endpoint.');
    return {x:value.x,y:value.y};
  };
  return {span:[point(raw.span[0]),point(raw.span[1])],printedMm:raw.printedMm};
}

export function parseSourceRegionCalibration(rect:SourceRegionRect, value:unknown): SourceRegionCalibration {
  if (!Array.isArray(value) || value.length!==2) throw new Error('Calibration needs exactly two printed dimensions.');
  const witnesses=[parseWitness(value[0]),parseWitness(value[1])] as const;
  // Recompute and validate on import, not from a persisted result or title scale.
  fitPlanCalibration(rect,...witnesses);
  return witnesses;
}

export function sameSourceRegionBasis(a:SourceRegion,b:SourceRegion) {
  return a.id===b.id && a.pageNumber===b.pageNumber
    && (!a.pageId || !b.pageId || a.pageId===b.pageId)
    && a.view===b.view && a.scale===b.scale
    && a.rect.x===b.rect.x && a.rect.y===b.rect.y && a.rect.width===b.rect.width && a.rect.height===b.rect.height;
}

export function resolveRegionPageNumber(
  region: Pick<SourceRegion, 'pageNumber' | 'pageId'>,
  pageGraph?: { pages: readonly { pageId: string; currentIndex?: number }[] } | null,
): number {
  if (region.pageId && pageGraph?.pages.length) {
    const idx = pageGraph.pages.findIndex(p => p.pageId === region.pageId);
    if (idx >= 0) return idx + 1;
  }
  return region.pageNumber;
}

const positiveFinite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0;
const finiteNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const point2d = (x: unknown): x is RegionPoint2D => record(x) && finiteNum(x.x) && finiteNum(x.y);
const regionIdString = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0 && x.length <= 160;

function sanitizeAdvancedSettings(raw: unknown, warnings: string[]): RegionAdvancedSettings | undefined {
  if (raw === undefined) return undefined;
  if (!record(raw)) { warnings.push('Ignored invalid region advanced settings.'); return undefined; }
  const out: RegionAdvancedSettings = {};
  const knownKeys = new Set([
    'tolerancePt', 'joinSheetMm', 'strokeWidthMode', 'thickStrokePt', 'minPairWidthPt', 'maxPairWidthPt',
    'layers', 'isoAxes', 'modelOrigin', 'mmPerPt', 'connectBranches', 'recognizeFittings',
    'drafting', 'strokeFocus', 'schematicDashedSignals', 'dimensionUnit',
  ]);
  for (const key of Object.keys(raw)) {
    if (!knownKeys.has(key)) warnings.push(`Ignored unknown region setting "${key}".`);
  }
  if (raw.tolerancePt !== undefined) {
    if (positiveFinite(raw.tolerancePt)) out.tolerancePt = raw.tolerancePt;
    else warnings.push('Ignored invalid geometric tolerance.');
  }
  if (raw.joinSheetMm !== undefined) {
    if (positiveFinite(raw.joinSheetMm)) out.joinSheetMm = raw.joinSheetMm;
    else warnings.push('Ignored invalid NTS join distance.');
  }
  if (raw.strokeWidthMode !== undefined) {
    if (raw.strokeWidthMode === 'auto' || raw.strokeWidthMode === 'manual') out.strokeWidthMode = raw.strokeWidthMode;
    else warnings.push('Ignored invalid stroke-width mode.');
  }
  if (raw.thickStrokePt !== undefined) {
    if (positiveFinite(raw.thickStrokePt)) out.thickStrokePt = raw.thickStrokePt;
    else warnings.push('Ignored invalid stroke-width threshold.');
  }
  if (raw.minPairWidthPt !== undefined) {
    if (positiveFinite(raw.minPairWidthPt)) out.minPairWidthPt = raw.minPairWidthPt;
    else warnings.push('Ignored invalid minimum OD pair width.');
  }
  if (raw.maxPairWidthPt !== undefined) {
    if (positiveFinite(raw.maxPairWidthPt)) out.maxPairWidthPt = raw.maxPairWidthPt;
    else warnings.push('Ignored invalid maximum OD pair width.');
  }
  if (raw.layers !== undefined) {
    if (Array.isArray(raw.layers) && raw.layers.every(v => typeof v === 'string')) {
      out.layers = raw.layers.map(v => v.trim()).filter(Boolean);
    } else warnings.push('Ignored invalid layer inclusion list.');
  }
  if (raw.isoAxes !== undefined) {
    if (record(raw.isoAxes) && point2d(raw.isoAxes.x) && point2d(raw.isoAxes.y) && point2d(raw.isoAxes.z)) {
      out.isoAxes = {
        x: { x: raw.isoAxes.x.x, y: raw.isoAxes.x.y },
        y: { x: raw.isoAxes.y.x, y: raw.isoAxes.y.y },
        z: { x: raw.isoAxes.z.x, y: raw.isoAxes.z.y },
      };
    } else warnings.push('Ignored invalid isometric axes.');
  }
  if (raw.modelOrigin !== undefined) {
    if (record(raw.modelOrigin)) {
      const origin: NonNullable<RegionAdvancedSettings['modelOrigin']> = {};
      if (raw.modelOrigin.x !== undefined && finiteNum(raw.modelOrigin.x)) origin.x = raw.modelOrigin.x;
      if (raw.modelOrigin.y !== undefined && finiteNum(raw.modelOrigin.y)) origin.y = raw.modelOrigin.y;
      if (raw.modelOrigin.z !== undefined && finiteNum(raw.modelOrigin.z)) origin.z = raw.modelOrigin.z;
      if (Object.keys(origin).length) out.modelOrigin = origin;
    } else warnings.push('Ignored invalid physical origin.');
  }
  if (raw.mmPerPt !== undefined) {
    if (positiveFinite(raw.mmPerPt)) out.mmPerPt = raw.mmPerPt;
    else warnings.push('Ignored invalid mm/pt calibration override.');
  }
  if (raw.connectBranches !== undefined) {
    if (typeof raw.connectBranches === 'boolean') out.connectBranches = raw.connectBranches;
    else warnings.push('Ignored invalid branch connection toggle.');
  }
  if (raw.recognizeFittings !== undefined) {
    if (typeof raw.recognizeFittings === 'boolean') out.recognizeFittings = raw.recognizeFittings;
    else warnings.push('Ignored invalid fitting recognition toggle.');
  }
  if (raw.drafting !== undefined) {
    if (raw.drafting === 'separate' || raw.drafting === 'include') out.drafting = raw.drafting;
    else warnings.push('Ignored invalid drafting option.');
  }
  if (raw.strokeFocus !== undefined) {
    if (raw.strokeFocus === 'auto' || raw.strokeFocus === 'all') out.strokeFocus = raw.strokeFocus;
    else warnings.push('Ignored invalid stroke focus option.');
  }
  if (raw.schematicDashedSignals !== undefined) {
    if (typeof raw.schematicDashedSignals === 'boolean') out.schematicDashedSignals = raw.schematicDashedSignals;
    else warnings.push('Ignored invalid schematic dashed-signal toggle.');
  }
  if (raw.dimensionUnit !== undefined) {
    if (raw.dimensionUnit === 'mm' || raw.dimensionUnit === 'cm' || raw.dimensionUnit === 'm' || raw.dimensionUnit === 'in') {
      out.dimensionUnit = raw.dimensionUnit;
    } else warnings.push('Ignored invalid dimension unit.');
  }
  return Object.keys(out).length ? out : undefined;
}

function sanitizeSymbolTemplate(raw: unknown, warnings: string[]): SymbolTemplateDefinition | undefined {
  if (raw === undefined) return undefined;
  if (!record(raw) || typeof raw.name !== 'string' || !raw.name.trim() || typeof raw.componentType !== 'string' || !raw.componentType.trim()) {
    warnings.push('Ignored invalid symbol template definition.');
    return undefined;
  }
  const out: SymbolTemplateDefinition = {
    name: raw.name.trim().slice(0, 100),
    componentType: raw.componentType.trim().slice(0, 60),
  };
  if (typeof raw.id === 'string' && raw.id.trim()) out.id = raw.id.trim().slice(0, 160);
  if (typeof raw.version === 'number' && Number.isInteger(raw.version) && raw.version >= 1) out.version = raw.version;
  if (typeof raw.portCount === 'number' && Number.isInteger(raw.portCount) && raw.portCount >= 0 && raw.portCount <= 64) {
    out.portCount = raw.portCount;
  }
  if (typeof raw.allowRotation === 'boolean') out.allowRotation = raw.allowRotation;
  if (typeof raw.allowReflection === 'boolean') out.allowReflection = raw.allowReflection;
  if (typeof raw.allowUniformScale === 'boolean') out.allowUniformScale = raw.allowUniformScale;
  if (record(raw.normalizationTransform) && point2d(raw.normalizationTransform.origin) && positiveFinite(raw.normalizationTransform.scale)) {
    out.normalizationTransform = {
      origin: { x: raw.normalizationTransform.origin.x, y: raw.normalizationTransform.origin.y },
      scale: raw.normalizationTransform.scale,
    };
  }
  const connTypes = new Set(['process', 'signal', 'hydraulic', 'mechanical', 'electrical', 'unknown']);
  if (Array.isArray(raw.ports)) {
    const ports: SymbolPortDefinition[] = [];
    raw.ports.forEach((p, idx) => {
      if (!point2d(p)) return;
      const pr = p as unknown as Record<string, unknown>;
      const port: SymbolPortDefinition = {
        id: typeof pr.id === 'string' && pr.id.trim() ? pr.id.trim().slice(0, 64) : `p-${idx + 1}`,
        x: p.x,
        y: p.y,
      };
      if (point2d(pr.orientation)) port.orientation = { x: pr.orientation.x, y: pr.orientation.y };
      if (typeof pr.connectionType === 'string' && connTypes.has(pr.connectionType)) {
        port.connectionType = pr.connectionType as SymbolPortDefinition['connectionType'];
      }
      if (typeof pr.label === 'string' && pr.label.trim()) port.label = pr.label.trim().slice(0, 64);
      ports.push(port);
    });
    if (ports.length) out.ports = ports;
  }
  if (Array.isArray(raw.segments)) {
    const segments = raw.segments.flatMap(s =>
      record(s) && point2d(s.a) && point2d(s.b)
        ? [{ a: { x: s.a.x, y: s.a.y }, b: { x: s.b.x, y: s.b.y } }]
        : [],
    );
    if (segments.length) out.segments = segments;
  }
  if (Array.isArray(raw.sourcePieceIds)) {
    const ids = raw.sourcePieceIds.filter((v): v is string => typeof v === 'string' && v.length > 0);
    if (ids.length) out.sourcePieceIds = ids;
  }
  if (Array.isArray(raw.sourceOccurrenceRefs)) {
    const refs: SymbolOccurrenceRef[] = [];
    for (const r of raw.sourceOccurrenceRefs) {
      if (!record(r) || typeof r.pathId !== 'string' || !r.pathId.trim()) continue;
      const ref: SymbolOccurrenceRef = { pathId: r.pathId.trim() };
      if (typeof r.pageId === 'string' && r.pageId.trim()) ref.pageId = r.pageId.trim();
      if (typeof r.pageNumber === 'number' && Number.isSafeInteger(r.pageNumber) && r.pageNumber >= 1) ref.pageNumber = r.pageNumber;
      if (typeof r.regionId === 'string' && r.regionId.trim()) ref.regionId = r.regionId.trim();
      if (record(r.interval) && finiteNum(r.interval.t0) && finiteNum(r.interval.t1)) {
        ref.interval = { t0: r.interval.t0, t1: r.interval.t1 };
      }
      refs.push(ref);
    }
    if (refs.length) out.sourceOccurrenceRefs = refs;
  }
  if (typeof raw.sourceRegionId === 'string' && raw.sourceRegionId.trim()) {
    out.sourceRegionId = raw.sourceRegionId.trim().slice(0, 160);
  }
  return out;
}

export function sanitizeRegionRecognition(raw: unknown, warnings: string[] = []): RegionRecognition | undefined {
  if (raw === undefined) return undefined;
  if (!record(raw)) {
    warnings.push('Recovered region without invalid recognition metadata.');
    return undefined;
  }
  const knownKeys = new Set([
    'purpose', 'discipline', 'source', 'targets', 'representation', 'scaleBasis', 'sectionCutConfirmed',
    'groupId', 'relatedRegionIds', 'parentRegionId', 'advanced', 'symbolTemplate',
  ]);
  for (const key of Object.keys(raw)) {
    if (!knownKeys.has(key)) warnings.push(`Ignored unknown recognition field "${key}".`);
  }
  let purpose: RegionPurpose = 'unknown';
  if (member(REGION_PURPOSES, raw.purpose)) {
    purpose = raw.purpose;
  } else if (raw.purpose !== undefined) {
    warnings.push('Unrecognized region purpose fell back to unknown (General CAD).');
  }
  const out: RegionRecognition = { purpose };
  if (raw.sectionCutConfirmed === true) out.sectionCutConfirmed = true;
  if (raw.discipline !== undefined) {
    if (member(ENGINEERING_DISCIPLINES, raw.discipline)) out.discipline = raw.discipline;
    else warnings.push('Ignored unrecognized engineering discipline.');
  }
  if (raw.source !== undefined) {
    if (member(RECOGNITION_SOURCES, raw.source)) out.source = raw.source;
    else warnings.push('Ignored unrecognized recognition source.');
  }
  if (raw.targets !== undefined) {
    if (Array.isArray(raw.targets)) {
      const valid = [...new Set(raw.targets.filter((t): t is RecognitionTarget => member(RECOGNITION_TARGETS, t)))];
      if (valid.length !== raw.targets.length) warnings.push('Skipped unrecognized recognition targets.');
      if (valid.length > 0 || raw.targets.length === 0) out.targets = valid;
    } else {
      warnings.push('Ignored invalid recognition targets list.');
    }
  }
  if (raw.representation !== undefined) {
    if (member(RECOGNITION_REPRESENTATIONS, raw.representation)) out.representation = raw.representation;
    else warnings.push('Ignored unrecognized representation setting.');
  }
  if (raw.scaleBasis !== undefined) {
    if (member(RECOGNITION_SCALE_BASES, raw.scaleBasis)) out.scaleBasis = raw.scaleBasis;
    else warnings.push('Ignored unrecognized scale basis.');
  }
  if (raw.groupId !== undefined) {
    if (regionIdString(raw.groupId)) out.groupId = raw.groupId.trim();
    else warnings.push('Ignored invalid recognition group ID.');
  }
  if (raw.relatedRegionIds !== undefined) {
    if (Array.isArray(raw.relatedRegionIds)) {
      const ids = [...new Set(raw.relatedRegionIds.filter(regionIdString).map(id => id.trim()))];
      if (ids.length !== raw.relatedRegionIds.length) warnings.push('Skipped invalid related region IDs.');
      if (ids.length) out.relatedRegionIds = ids;
    } else {
      warnings.push('Ignored invalid relatedRegionIds list.');
    }
  }
  if (raw.parentRegionId !== undefined) {
    if (regionIdString(raw.parentRegionId)) out.parentRegionId = raw.parentRegionId.trim();
    else warnings.push('Ignored invalid parentRegionId.');
  }
  const advanced = sanitizeAdvancedSettings(raw.advanced, warnings);
  if (advanced) out.advanced = advanced;
  const symbolTemplate = sanitizeSymbolTemplate(raw.symbolTemplate, warnings);
  if (symbolTemplate) out.symbolTemplate = symbolTemplate;
  return out;
}

export function parseSourceRegionWithWarnings(raw: unknown): { region: SourceRegion; warnings: string[] } {
  if (!record(raw) || typeof raw.id !== 'string' || !/^region-[a-f0-9-]{36}$/.test(raw.id)
    || typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 100
    || typeof raw.pageNumber !== 'number' || !Number.isSafeInteger(raw.pageNumber) || raw.pageNumber < 1
    || !member(REGION_VIEWS, raw.view) || !member(REGION_SCALES, raw.scale) || !member(REGION_LINES, raw.lines)
    || !record(raw.rect)) throw new Error('Invalid source region.');
  const { x, y, width, height } = raw.rect;
  if (!coordinate(x) || !coordinate(y) || !coordinate(width) || !coordinate(height) || width < 4 || height < 4
    || x + width > 1_000_000 || y + height > 1_000_000) throw new Error('Invalid source region bounds.');
  const rect={x,y,width,height};
  const region:SourceRegion={id:raw.id,pageNumber:raw.pageNumber,
    ...(typeof raw.pageId==='string'&&raw.pageId.trim()?{pageId:raw.pageId.trim().slice(0,160)}:{}),
    name:raw.name.trim(),rect,
    view:raw.view,scale:raw.scale,lines:raw.lines};
  if (raw.ocrProfile!==undefined) {
    if (!member(REGION_OCR_PROFILES,raw.ocrProfile)) throw new Error('Invalid source OCR profile.');
    region.ocrProfile=raw.ocrProfile;
  }
  if (raw.imageCleanup!==undefined) {
    if (!isOcrRegionImageCleanup(raw.imageCleanup)) throw new Error('Invalid source OCR image cleanup.');
    region.imageCleanup=raw.imageCleanup;
  }
  if (raw.calibration!==undefined) {
    if(!isScaledPlanRegion(region)) throw new Error('Only an explicitly scaled plan can retain calibration.');
    region.calibration=parseSourceRegionCalibration(rect,raw.calibration);
  }
  const warnings: string[] = [];
  if (raw.recognition !== undefined) {
    const recognition = sanitizeRegionRecognition(raw.recognition, warnings);
    if (recognition) {
      if(region.view!=='section')delete recognition.sectionCutConfirmed;
      region.recognition = recognition;
    }
  }
  return { region, warnings };
}

export function parseSourceRegion(raw: unknown): SourceRegion {
  return parseSourceRegionWithWarnings(raw).region;
}

export function parseSourceRegionsWithWarnings(raw: unknown): { regions: SourceRegion[]; warnings: string[] } {
  if (!Array.isArray(raw) || raw.length > MAX_SOURCE_REGIONS) throw new Error('Source region limit reached or invalid source regions.');
  const warnings: string[] = [];
  const parsed = raw.map(item => {
    const result = parseSourceRegionWithWarnings(item);
    warnings.push(...result.warnings);
    return result.region;
  });
  const ids = new Set(parsed.map(r => r.id));
  if (ids.size !== parsed.length) throw new Error('Duplicate source region ID.');
  const regions = parsed.map(region => {
    if (!region.recognition) return region;
    let changed = false;
    let related = region.recognition.relatedRegionIds;
    if (related) {
      const next = related.filter(id => id !== region.id && ids.has(id));
      if (next.length !== related.length) {
        warnings.push(`Cleaned up missing related region reference in "${region.name}".`);
        related = next.length ? next : undefined;
        changed = true;
      }
    }
    let parentRegionId = region.recognition.parentRegionId;
    if (parentRegionId && (parentRegionId === region.id || !ids.has(parentRegionId))) {
      warnings.push(`Cleared missing parent region reference in "${region.name}".`);
      parentRegionId = undefined;
      changed = true;
    }
    if (!changed) return region;
    const recognition = { ...region.recognition };
    if (related) recognition.relatedRegionIds = related; else delete recognition.relatedRegionIds;
    if (parentRegionId) recognition.parentRegionId = parentRegionId; else delete recognition.parentRegionId;
    return { ...region, recognition };
  });
  return { regions, warnings };
}

export function parseSourceRegions(raw: unknown): SourceRegion[] {
  return parseSourceRegionsWithWarnings(raw).regions;
}

export function parseRecognitionGroupsWithWarnings(
  raw: unknown,
  validRegionIds?: ReadonlySet<string>,
): { groups: RecognitionGroup[]; warnings: string[] } {
  if (raw === undefined) return { groups: [], warnings: [] };
  if (!Array.isArray(raw) || raw.length > MAX_RECOGNITION_GROUPS) {
    return { groups: [], warnings: ['Ignored invalid recognition groups collection.'] };
  }
  const warnings: string[] = [];
  const seenIds = new Set<string>();
  const groups: RecognitionGroup[] = [];
  for (const item of raw) {
    if (!record(item) || typeof item.id !== 'string' || !item.id.trim() || item.id.length > 160
      || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 100) {
      warnings.push('Skipped unreadable recognition group.');
      continue;
    }
    const id = item.id.trim();
    if (seenIds.has(id)) {
      warnings.push(`Skipped duplicate recognition group "${id}".`);
      continue;
    }
    seenIds.add(id);
    const primaryRaw = Array.isArray(item.primaryRegionIds) ? item.primaryRegionIds : [];
    const primaryRegionIds = [...new Set(primaryRaw.filter(regionIdString).map(v => v.trim()))]
      .filter(rid => !validRegionIds || validRegionIds.has(rid));
    if (primaryRegionIds.length !== primaryRaw.length) {
      warnings.push(`Cleaned up missing primary region reference in group "${item.name.trim()}".`);
    }
    const relatedRaw = Array.isArray(item.relatedRegions) ? item.relatedRegions : [];
    const relatedRegions: RecognitionGroupRelation[] = [];
    const seenRel = new Set<string>();
    for (const rel of relatedRaw) {
      if (!record(rel) || !regionIdString(rel.regionId) || !member(REGION_RELATIONSHIP_KINDS, rel.relationship)) {
        warnings.push(`Skipped invalid group relation in "${item.name.trim()}".`);
        continue;
      }
      const regionId = rel.regionId.trim();
      if (validRegionIds && !validRegionIds.has(regionId)) {
        warnings.push(`Removed deleted region "${regionId}" from group "${item.name.trim()}".`);
        continue;
      }
      const key = `${regionId}:${rel.relationship}`;
      if (seenRel.has(key)) continue;
      seenRel.add(key);
      const relation: RecognitionGroupRelation = { regionId, relationship: rel.relationship };
      if (typeof rel.id === 'string' && rel.id.trim()) relation.id = rel.id.trim().slice(0, 160);
      if (Array.isArray(rel.targets)) {
        const targets = [...new Set(rel.targets.filter((t): t is RecognitionTarget => member(RECOGNITION_TARGETS, t)))];
        if (targets.length) relation.targets = targets;
      }
      if (record(rel.scopeRect) && coordinate(rel.scopeRect.x) && coordinate(rel.scopeRect.y)
        && positiveFinite(rel.scopeRect.width) && positiveFinite(rel.scopeRect.height)) {
        relation.scopeRect = {
          x: rel.scopeRect.x, y: rel.scopeRect.y, width: rel.scopeRect.width, height: rel.scopeRect.height,
        };
      }
      if (record(rel.transform) && finiteNum(rel.transform.offsetX) && finiteNum(rel.transform.offsetY)) {
        relation.transform = {
          offsetX: rel.transform.offsetX,
          offsetY: rel.transform.offsetY,
          ...(positiveFinite(rel.transform.scale) ? { scale: rel.transform.scale } : {}),
          ...(finiteNum(rel.transform.rotationDeg) ? { rotationDeg: rel.transform.rotationDeg } : {}),
        };
      }
      relatedRegions.push(relation);
    }
    groups.push({ id, name: item.name.trim(), primaryRegionIds, relatedRegions });
  }
  return { groups, warnings };
}

export function parseRecognitionGroups(raw: unknown, validRegionIds?: ReadonlySet<string>): RecognitionGroup[] {
  return parseRecognitionGroupsWithWarnings(raw, validRegionIds).groups;
}

export function resetRegionRecognitionField<T extends { recognition?: RegionRecognition }>(
  region: T,
  field: keyof RegionRecognition | keyof RegionAdvancedSettings,
  isAdvanced = false,
): T {
  if (!region.recognition) return region;
  if (isAdvanced) {
    if (!region.recognition.advanced) return region;
    const advanced = { ...region.recognition.advanced };
    delete advanced[field as keyof RegionAdvancedSettings];
    const nextRec: RegionRecognition = { ...region.recognition };
    if (Object.keys(advanced).length) nextRec.advanced = advanced;
    else delete nextRec.advanced;
    return { ...region, recognition: nextRec };
  }
  const nextRec: RegionRecognition = { ...region.recognition };
  if (field === 'purpose') nextRec.purpose = 'unknown';
  else delete nextRec[field as keyof Omit<RegionRecognition, 'purpose'>];
  return { ...region, recognition: nextRec };
}

/** Single authoritative group-edge graph with directed cycle detection (C00.02a / C00-T20). */
export function detectAndResolveGroupCycles(
  regions: readonly SourceRegion[],
  groups: readonly RecognitionGroup[],
): {
  edgesByPrimary: Map<string, RecognitionGroupRelation[]>;
  alternateViews: Map<string, string[]>;
  warnings: string[];
} {
  const edgesByPrimary = new Map<string, RecognitionGroupRelation[]>();
  const alternateViews = new Map<string, string[]>();
  const warnings: string[] = [];
  const validIds = new Set(regions.map(r => r.id));

  const addDirected = (primaryId: string, rel: RecognitionGroupRelation) => {
    if (primaryId === rel.regionId) {
      warnings.push(`Rejected self-referential dependency on region "${primaryId}".`);
      return;
    }
    if (!validIds.has(primaryId) || !validIds.has(rel.regionId)) return;
    const list = edgesByPrimary.get(primaryId) ?? [];
    if (!list.some(e => e.regionId === rel.regionId && e.relationship === rel.relationship)) {
      list.push(rel);
      edgesByPrimary.set(primaryId, list);
    }
  };

  for (const group of groups) {
    for (const primaryId of group.primaryRegionIds) {
      for (const rel of group.relatedRegions) {
        if (rel.relationship === 'alternate-view') {
          if (primaryId !== rel.regionId && validIds.has(primaryId) && validIds.has(rel.regionId)) {
            const aList = alternateViews.get(primaryId) ?? [];
            if (!aList.includes(rel.regionId)) aList.push(rel.regionId);
            alternateViews.set(primaryId, aList);
            const bList = alternateViews.get(rel.regionId) ?? [];
            if (!bList.includes(primaryId)) bList.push(primaryId);
            alternateViews.set(rel.regionId, bList);
          }
          continue;
        }
        addDirected(primaryId, rel);
      }
    }
  }

  for (const r of regions) {
    for (const relId of r.recognition?.relatedRegionIds ?? []) {
      const relRegion = regions.find(candidate => candidate.id === relId);
      const inferredRel: RegionRelationshipKind =
        relRegion?.recognition?.purpose === 'material-table' ? 'material-schedule'
          : relRegion?.recognition?.purpose === 'dimensions' ? 'dimensions'
            : relRegion?.recognition?.purpose === 'coordinates' ? 'coordinates'
              : relRegion?.recognition?.purpose === 'symbol-legend' || relRegion?.recognition?.purpose === 'symbol-example' ? 'legend'
                : relRegion?.recognition?.purpose === 'drawing-metadata' ? 'metadata'
                  : relRegion?.recognition?.purpose === 'exclusion' ? 'exclusion'
                    : 'notes';
      addDirected(r.id, { regionId: relId, relationship: inferredRel });
    }
  }

  // DFS cycle elimination over directed dependencies.
  const state = new Map<string, 1 | 2>(); // 1=visiting, 2=visited
  const cleanedEdges = new Map<string, RecognitionGroupRelation[]>();
  for (const [id, list] of edgesByPrimary) cleanedEdges.set(id, [...list]);

  const visit = (node: string) => {
    state.set(node, 1);
    const list = cleanedEdges.get(node) ?? [];
    const kept: RecognitionGroupRelation[] = [];
    for (const edge of list) {
      const s = state.get(edge.regionId);
      if (s === 1) {
        warnings.push(`Skipped cyclic dependency between "${node}" and "${edge.regionId}".`);
        continue;
      }
      kept.push(edge);
      if (s === undefined) visit(edge.regionId);
    }
    cleanedEdges.set(node, kept);
    state.set(node, 2);
  };

  for (const id of [...cleanedEdges.keys()].sort()) {
    if (!state.has(id)) visit(id);
  }
  return { edgesByPrimary: cleanedEdges, alternateViews, warnings };
}

/** Keep derived region.recognition groupId/relatedRegionIds aligned with authoritative group graph. */
export function syncRegionGroupLinks(
  regions: readonly SourceRegion[],
  groups: readonly RecognitionGroup[],
): SourceRegion[] {
  const groupByMember = new Map<string, string>();
  for (const g of groups) {
    for (const id of g.primaryRegionIds) if (!groupByMember.has(id)) groupByMember.set(id, g.id);
    for (const rel of g.relatedRegions) if (!groupByMember.has(rel.regionId)) groupByMember.set(rel.regionId, g.id);
  }
  return regions.map(r => {
    const groupId = groupByMember.get(r.id);
    if (!r.recognition && !groupId) return r;
    const rec: RegionRecognition = r.recognition ? { ...r.recognition } : { purpose: 'unknown' };
    let changed = false;
    if (groupId && rec.groupId !== groupId) {
      rec.groupId = groupId;
      changed = true;
    } else if (!groupId && rec.groupId && !groups.some(g => g.id === rec.groupId)) {
      delete rec.groupId;
      changed = true;
    }
    if (rec.parentRegionId === r.id) {
      delete rec.parentRegionId;
      changed = true;
    }
    if (rec.relatedRegionIds?.includes(r.id)) {
      const next = rec.relatedRegionIds.filter(id => id !== r.id);
      if (next.length) rec.relatedRegionIds = next;
      else delete rec.relatedRegionIds;
      changed = true;
    }
    return changed ? { ...r, recognition: rec } : r;
  });
}

export function duplicateSourceRegionDraft(region: SourceRegion): SourceRegion {
  const id = 'region-' + crypto.randomUUID();
  const baseName = region.name.trim().slice(0, 90);
  const copy: SourceRegion = {
    ...region,
    id,
    name: `${baseName} (copy)`.slice(0, 100),
    rect: { ...region.rect },
    ...(region.calibration ? { calibration: [{ ...region.calibration[0], span: [{ ...region.calibration[0].span[0] }, { ...region.calibration[0].span[1] }] }, { ...region.calibration[1], span: [{ ...region.calibration[1].span[0] }, { ...region.calibration[1].span[1] }] }] as const } : {}),
    ...(region.imageCleanup ? { imageCleanup: region.imageCleanup } : {}),
    ...(region.recognition ? {
      recognition: {
        ...region.recognition,
        sectionCutConfirmed:undefined,
        ...(region.recognition.targets ? { targets: [...region.recognition.targets] } : {}),
        ...(region.recognition.relatedRegionIds ? { relatedRegionIds: [...region.recognition.relatedRegionIds] } : {}),
        ...(region.recognition.advanced ? { advanced: { ...region.recognition.advanced } } : {}),
        ...(region.recognition.symbolTemplate ? {
          symbolTemplate: {
            ...region.recognition.symbolTemplate,
            id: undefined,
            sourceRegionId: id,
            ...(region.recognition.symbolTemplate.normalizationTransform ? {
              normalizationTransform: {
                origin: { ...region.recognition.symbolTemplate.normalizationTransform.origin },
                scale: region.recognition.symbolTemplate.normalizationTransform.scale,
              },
            } : {}),
            ...(region.recognition.symbolTemplate.ports ? {
              ports: region.recognition.symbolTemplate.ports.map(p => ({
                ...p,
                ...(p.orientation ? { orientation: { ...p.orientation } } : {}),
              })),
            } : {}),
            ...(region.recognition.symbolTemplate.sourceOccurrenceRefs ? {
              sourceOccurrenceRefs: region.recognition.symbolTemplate.sourceOccurrenceRefs.map(ref => ({
                ...ref,
                ...(ref.interval ? { interval: { ...ref.interval } } : {}),
              })),
            } : {}),
          },
        } : {}),
      },
    } : {}),
  };
  return copy;
}

export function rectFromDrag(a: {x:number;y:number}, b: {x:number;y:number}): SourceRegionRect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function fitsSourcePage(rect: SourceRegionRect, width: number, height: number) {
  return rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width + 1e-6 && rect.y + rect.height <= height + 1e-6;
}
