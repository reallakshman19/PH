import { fitPlanCalibration, type PlanWitness } from '@/core/scaled-plan/planCalibration';
import { isOcrRegionImageCleanup, type OcrRegionImageCleanup } from '@/core/ocr/ocrRegionModel';

// Coordinates are PDF.js page view-space points at scale 1, including intrinsic rotation.
export const REGION_VIEWS = ['unknown', 'plan', 'elevation', 'section', 'isometric', 'schematic'] as const;
export const REGION_SCALES = ['unknown', 'nts', 'scaled'] as const;
export const REGION_LINES = ['unknown', 'centerline', 'paired-outlines', 'hidden-line', 'drafting'] as const;
export const REGION_OCR_PROFILES = ['clean-text','low-contrast','ruled-table','equation'] as const;
export type SourceRegionOcrProfile = typeof REGION_OCR_PROFILES[number];
export const MAX_SOURCE_REGIONS = 1_000;
export type SourceRegionRect = { x: number; y: number; width: number; height: number };
export type SourceRegion = {
  id: string; pageNumber: number; name: string; rect: SourceRegionRect;
  view: typeof REGION_VIEWS[number]; scale: typeof REGION_SCALES[number]; lines: typeof REGION_LINES[number];
  calibration?: SourceRegionCalibration;
  ocrProfile?: SourceRegionOcrProfile;
  imageCleanup?: OcrRegionImageCleanup;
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
  return a.id===b.id && a.pageNumber===b.pageNumber && a.view===b.view && a.scale===b.scale
    && a.rect.x===b.rect.x && a.rect.y===b.rect.y && a.rect.width===b.rect.width && a.rect.height===b.rect.height;
}

export function parseSourceRegion(raw: unknown): SourceRegion {
  if (!record(raw) || typeof raw.id !== 'string' || !/^region-[a-f0-9-]{36}$/.test(raw.id)
    || typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 100
    || typeof raw.pageNumber !== 'number' || !Number.isSafeInteger(raw.pageNumber) || raw.pageNumber < 1
    || !member(REGION_VIEWS, raw.view) || !member(REGION_SCALES, raw.scale) || !member(REGION_LINES, raw.lines)
    || !record(raw.rect)) throw new Error('Invalid source region.');
  const { x, y, width, height } = raw.rect;
  if (!coordinate(x) || !coordinate(y) || !coordinate(width) || !coordinate(height) || width < 4 || height < 4
    || x + width > 1_000_000 || y + height > 1_000_000) throw new Error('Invalid source region bounds.');
  const rect={x,y,width,height};
  const region:SourceRegion={id:raw.id,pageNumber:raw.pageNumber,name:raw.name.trim(),rect,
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
  return region;
}

export function parseSourceRegions(raw: unknown): SourceRegion[] {
  if (!Array.isArray(raw) || raw.length > MAX_SOURCE_REGIONS) throw new Error('Source region limit reached or invalid source regions.');
  const regions = raw.map(parseSourceRegion);
  if (new Set(regions.map(r => r.id)).size !== regions.length) throw new Error('Duplicate source region ID.');
  return regions;
}

export function rectFromDrag(a: {x:number;y:number}, b: {x:number;y:number}): SourceRegionRect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function fitsSourcePage(rect: SourceRegionRect, width: number, height: number) {
  return rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= width + 1e-6 && rect.y + rect.height <= height + 1e-6;
}
