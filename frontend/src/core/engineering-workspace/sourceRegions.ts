// Coordinates are PDF.js page view-space points at scale 1, including intrinsic rotation.
export const REGION_VIEWS = ['unknown', 'plan', 'elevation', 'section', 'isometric', 'schematic'] as const;
export const REGION_SCALES = ['unknown', 'nts', 'scaled'] as const;
export const REGION_LINES = ['unknown', 'centerline', 'paired-outlines', 'hidden-line', 'drafting'] as const;
export const MAX_SOURCE_REGIONS = 1_000;
export type SourceRegionRect = { x: number; y: number; width: number; height: number };
export type SourceRegion = {
  id: string; pageNumber: number; name: string; rect: SourceRegionRect;
  view: typeof REGION_VIEWS[number]; scale: typeof REGION_SCALES[number]; lines: typeof REGION_LINES[number];
};

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const coordinate = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1_000_000;
const member = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && values.some(item => item === value);

export function parseSourceRegion(raw: unknown): SourceRegion {
  if (!record(raw) || typeof raw.id !== 'string' || !/^region-[a-f0-9-]{36}$/.test(raw.id)
    || typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 100
    || typeof raw.pageNumber !== 'number' || !Number.isSafeInteger(raw.pageNumber) || raw.pageNumber < 1
    || !member(REGION_VIEWS, raw.view) || !member(REGION_SCALES, raw.scale) || !member(REGION_LINES, raw.lines)
    || !record(raw.rect)) throw new Error('Invalid source region.');
  const { x, y, width, height } = raw.rect;
  if (!coordinate(x) || !coordinate(y) || !coordinate(width) || !coordinate(height) || width < 4 || height < 4
    || x + width > 1_000_000 || y + height > 1_000_000) throw new Error('Invalid source region bounds.');
  return { id: raw.id, pageNumber: raw.pageNumber, name: raw.name.trim(), rect: { x, y, width, height },
    view: raw.view, scale: raw.scale, lines: raw.lines };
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
