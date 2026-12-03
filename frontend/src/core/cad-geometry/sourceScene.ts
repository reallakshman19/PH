import { extractVectorsFromOperatorList } from './pdfOperatorVectorExtractor';
import type { AffineMatrix2D, CadHarvestedPath, CadOperatorListInput } from './types';

export interface SceneRect { x: number; y: number; width: number; height: number }
export interface SourceSceneInput {
  operatorList: CadOperatorListInput;
  pageNumber: number;
  width: number;
  height: number;
  viewportTransform: AffineMatrix2D;
  region?: SceneRect;
  regionPolicy?: 'contained';
}
export interface SourceScenePath extends CadHarvestedPath {
  bounds: SceneRect;
}
export interface SourceScene {
  pageNumber: number;
  width: number;
  height: number;
  region: SceneRect;
  paths: SourceScenePath[];
  outside: number;
  crossing?: number;
  imageOps: number;
  clipOps: number;
  layers: string[];
}

export function sceneIntersects(a: SceneRect, b: SceneRect): boolean {
  return a.x <= b.x + b.width && a.x + a.width >= b.x &&
    a.y <= b.y + b.height && a.y + a.height >= b.y;
}

export function buildSourceScene(input: SourceSceneInput): SourceScene {
  const { pageNumber, width, height, operatorList, viewportTransform } = input;
  const r = input.region ?? { x: 0, y: 0, width, height };
  const x = Math.max(0, r.x), y = Math.max(0, r.y);
  const region = { x, y, width: Math.min(width, r.x + r.width) - x, height: Math.min(height, r.y + r.height) - y };
  if (![x, y, region.width, region.height].every(Number.isFinite) || region.width <= 0 || region.height <= 0) {
    throw new Error('The selected region is outside the PDF page.');
  }
  const result = extractVectorsFromOperatorList(operatorList, {
    pageNumber, pageWidth: width, pageHeight: height, viewportTransform,
    extractOptions: { pathsOnly: true },
  });
  const paths: SourceScenePath[] = [];
  let outside = 0;
  let crossing = 0;
  for (const path of result.geometry.paths) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    const include = (p: { x: number; y: number }) => {
      x1 = Math.min(x1, p.x); x2 = Math.max(x2, p.x);
      y1 = Math.min(y1, p.y); y2 = Math.max(y2, p.y);
    };
    for (const sub of path.subpaths) {
      for (const op of sub.operations) {
        if (op.type === 'move' || op.type === 'line') include(op.point);
        else if (op.type === 'curve') { include(op.p1); include(op.p2); include(op.p3); }
      }
    }
    if (![x1,y1,x2,y2].every(Number.isFinite)) continue;
    const pad = Math.max(.5, path.strokeWidth * 2);
    const bounds = { x: x1-pad, y: y1-pad, width: x2-x1+2*pad, height: y2-y1+2*pad };
    if (!sceneIntersects(region, bounds)) { outside++; continue; }
    if (input.regionPolicy === 'contained' && !(bounds.x >= region.x && bounds.y >= region.y
      && bounds.x + bounds.width <= region.x + region.width && bounds.y + bounds.height <= region.y + region.height)) {
      crossing++; continue;
    }
    paths.push({ ...path, bounds });
  }
  let clipOps = 0;
  for (const fn of operatorList.fnArray) {
    if (fn === operatorList.ops.clip || fn === operatorList.ops.eoClip) clipOps++;
  }
  return { pageNumber, width, height, region, paths, outside, ...(input.regionPolicy === 'contained' ? {crossing} : {}), imageOps: result.imageXObjectCount,
    clipOps, layers: [...new Set(paths.flatMap(p => p.layerName ? [p.layerName] : []))].sort() };
}
