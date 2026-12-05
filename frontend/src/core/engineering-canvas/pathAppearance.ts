import type { CadHarvestedPath } from '../cad-geometry/types';
import type { SourceScenePath } from '../cad-geometry/sourceScene';
import type { AppearanceSnapshot } from '../annotations/appearance';
import type { AppearanceField } from '../annotations/appearanceCapabilities';
import { expandBounds, pathGeometryBounds, pathPaintBounds } from './pathBounds';

export type CadPaintPatch = Partial<Pick<CadHarvestedPath, 'strokeColor'|'fillColor'|'strokeWidth'|'strokeAlpha'|'fillAlpha'|'dashArray'|'dashPhase'>>;
const hex = (v: unknown): v is string => typeof v === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v);
const number = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;
export function parseCadPaintPatch(value: unknown): CadPaintPatch {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid CAD appearance.');
  const row = value as Record<string, unknown>;
  const patch: CadPaintPatch = {};
  for (const k of ['strokeColor','fillColor'] as const) if (row[k] !== undefined) {
    if (!hex(row[k])) throw Error('Invalid CAD colour.');
    patch[k] = row[k];
  }
  for (const k of ['strokeWidth','strokeAlpha','fillAlpha'] as const) if (row[k] !== undefined) {
    if (!number(row[k], k === 'strokeWidth' ? 14400 : 1)) throw Error('Invalid CAD paint number.');
    patch[k] = row[k];
  }
  if (row.dashArray !== undefined) {
    if (!Array.isArray(row.dashArray) || row.dashArray.length > 128 || !row.dashArray.every(v => number(v, 14400))) throw Error('Invalid CAD dash.');
    patch.dashArray = [...row.dashArray];
  }
  if (row.dashPhase !== undefined) {
    if (typeof row.dashPhase !== 'number' || !Number.isFinite(row.dashPhase)) throw Error('Invalid CAD dash phase.');
    patch.dashPhase = row.dashPhase;
  }
  return patch;
}
export function captureCadAppearance(path: CadHarvestedPath): AppearanceSnapshot | undefined {
  if (path.content) return;
  const stroke = path.paintingOp.includes('stroke'), fill = path.paintingOp.includes('fill');
  const properties: AppearanceSnapshot['properties'] = {};
  if (stroke) {
    properties.borderColor = path.strokeColor ?? '#111111';
    properties.borderWidth = path.strokeWidth;
    const dash = path.dashArray ?? [];
    if (!dash.length || dash.every(n => n === 0)) properties.borderStyle = 'solid';
    else if (JSON.stringify(dash) === '[3,2]') properties.borderStyle = 'dashed';
    else if (JSON.stringify(dash) === '[1,1]') properties.borderStyle = 'dotted';
  }
  if (fill) properties.backgroundColor = path.fillColor ?? '#111111';
  const sa = path.strokeAlpha ?? 1, fa = path.fillAlpha ?? 1;
  if (!stroke || !fill || sa === fa) properties.opacity = stroke ? sa : fa;
  return { type: fill ? 'shape-rect' : 'line', properties };
}

export function planCadPaint(source: AppearanceSnapshot, target: CadHarvestedPath, fields?: readonly AppearanceField[], scale = 1): CadPaintPatch {
  const p = source.properties, patch: CadPaintPatch = {};
  if (target.content || !(scale > 0 && Number.isFinite(scale))) return patch;
  const selected = (f: AppearanceField) => !fields || fields.includes(f);
  const stroke = target.paintingOp.includes('stroke'), fill = target.paintingOp.includes('fill');
  if (stroke && selected('borderColor') && hex(p.borderColor) && p.borderColor !== target.strokeColor) patch.strokeColor = p.borderColor;
  if (stroke && selected('borderWidth') && number(p.borderWidth, 14400) && p.borderWidth / scale !== target.strokeWidth) patch.strokeWidth = p.borderWidth / scale;
  if (fill && selected('backgroundColor') && source.type !== 'comment' && source.type !== 'sticky-note' && hex(p.backgroundColor) && p.backgroundColor !== target.fillColor) patch.fillColor = p.backgroundColor;
  if (selected('opacity') && number(p.opacity, 1)) {
    if (stroke && p.opacity !== (target.strokeAlpha ?? 1)) patch.strokeAlpha = p.opacity;
    if (fill && p.opacity !== (target.fillAlpha ?? 1)) patch.fillAlpha = p.opacity;
  }
  if (stroke && selected('borderStyle')) {
    const dash = p.borderStyle === 'solid' ? [] : p.borderStyle === 'dashed' ? [3/scale,2/scale] : p.borderStyle === 'dotted' ? [1/scale,1/scale] : undefined;
    if (dash && JSON.stringify(dash) !== JSON.stringify(target.dashArray ?? [])) { patch.dashArray = dash; patch.dashPhase = 0; }
  }
  return parseCadPaintPatch(patch);
}

export function withCadPaint(path: SourceScenePath, paint?: CadPaintPatch): SourceScenePath {
  if (!paint || path.content || !Object.keys(paint).length) return path;
  const next = { ...path, ...paint };
  const geometry = pathGeometryBounds(next), painted = pathPaintBounds(next, geometry);
  if (!geometry || !painted) return path;
  const pad = expandBounds(geometry, Math.max(.5, next.strokeWidth * 2));
  const x = Math.min(pad.x, painted.x), y = Math.min(pad.y, painted.y);
  return { ...next, bounds: { x, y, width: Math.max(pad.x+pad.width, painted.x+painted.width)-x, height: Math.max(pad.y+pad.height, painted.y+painted.height)-y } };
}

export function matchesCadAppearance(source: AppearanceSnapshot, target: CadHarvestedPath, fields: readonly AppearanceField[], sameType: boolean): boolean {
  const actual = captureCadAppearance(target);
  if (!actual || (sameType && actual.type !== source.type)) return false;
  const comparable = fields.filter(f => source.properties[f] !== undefined);
  return comparable.length > 0 && comparable.every(f => actual.properties[f] !== undefined && String(actual.properties[f]).toLowerCase() === String(source.properties[f]).toLowerCase());
}
