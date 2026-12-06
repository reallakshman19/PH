import type { SceneRect } from '../cad-geometry/sourceScene';
import type { Point2D } from '../cad-geometry/types';
import { sourceClipMayAffectPath } from '../engineering-v3/geometry';
import type { NativePathEntity } from './pathScene';
import { transformNativePath } from './pathTransforms';

export interface NativeDxfExport {
  text: string;
  paths: number;
  entities: number;
  omitted: { content: number; clipped: number; invalid: number };
}

const TAU = 2 * Math.PI;
const positiveAngle = (angle: number) => ((angle % TAU) + TAU) % TAU;
const samePoint = (a: Point2D, b: Point2D) => a.x === b.x && a.y === b.y;
type Pair = readonly [number, string | number];

/**
 * Editable planar geometry, not PDF paint. One unit is one source sheet point
 * (unitless in CAD). Place the crop's bottom-left at 0,0 and make +Y point up.
 * Paths supplied here are a snapshot of the actual edited/visible model, not a raster trace.
 */
export function exportNativeDxf(input: readonly NativePathEntity[], region: SceneRect): NativeDxfExport {
  if (![region.x, region.y, region.width, region.height].every(Number.isFinite) || region.width <= 0 || region.height <= 0) {
    throw new Error('Cannot export an invalid Canvas region.');
  }
  const entities: Pair[][] = [];
  const omitted = { content: 0, clipped: 0, invalid: 0 };
  const layers = new Map<string, string>();
  const names = new Set(['0']);
  const seen = new Set<string>();
  const layerFor = (name?: string) => {
    if (!name) return '0';
    const mapped = layers.get(name);
    if (mapped) return mapped;
    const base = name.trim().replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 96) || 'Source';
    let layer = base;
    for (let i = 2; names.has(layer.toLowerCase()); i++) layer = base + '_' + i;
    layers.set(name, layer);
    names.add(layer.toLowerCase());
    return layer;
  };
  let paths = 0;
  for (const { renderShape, dx, dy } of input) {
    if (seen.has(renderShape.id)) continue;
    seen.add(renderShape.id);
    if (renderShape.content || renderShape.paintingOp === 'clip-only') { omitted.content++; continue; }
    const staged: Pair[][] = [];
    try {
      if (![dx, dy].every(Number.isFinite)) throw new Error('Non-finite placement');
      const painted = renderShape.clips?.length && (dx || dy)
        ? transformNativePath(renderShape, [1, 0, 0, 1, dx, dy]) : renderShape;
      if (sourceClipMayAffectPath(painted)) { omitted.clipped++; continue; }
      const xy = (p: Point2D): Point2D => {
        const x = p.x + dx - region.x, y = region.height - (p.y + dy - region.y);
        if (![x, y].every(Number.isFinite)) throw new Error('Non-finite point');
        return { x, y };
      };
      const vertex = (code: number, p: Point2D): Pair[] => [[code, p.x], [code + 10, p.y], [code + 20, 0]];
      const add = (name: string, subclass: string, data: Pair[]) => {
        staged.push([[0, name], [100, 'AcDbEntity'], [8, layerFor(renderShape.layerName)], [100, subclass], ...data]);
      };
      const line = (a: Point2D, b: Point2D) => {
        if (!samePoint(a, b)) add('LINE', 'AcDbLine', [...vertex(10, a), ...vertex(11, b)]);
      };
      const e = renderShape.analytic;
      if (e) {
        if (![e.rx, e.ry, e.rotation, e.start, e.sweep].every(Number.isFinite) || e.rx <= 0 || e.ry <= 0 || e.sweep === 0) {
          throw new Error('Invalid analytic curve');
        }
        const center = xy(e.center), full = Math.abs(e.sweep) >= TAU - 1e-12;
        if (full && e.rx === e.ry) {
          add('CIRCLE', 'AcDbCircle', [...vertex(10, center), [40, e.rx]]);
        } else {
          const swap = e.ry > e.rx;
          const major = swap
            ? { x: -e.ry * Math.sin(e.rotation), y: -e.ry * Math.cos(e.rotation) }
            : { x: e.rx * Math.cos(e.rotation), y: -e.rx * Math.sin(e.rotation) };
          const startOnPaper = e.sweep > 0 ? e.start + e.sweep : e.start;
          const start = full ? 0 : positiveAngle((swap ? Math.PI / 2 : 0) - startOnPaper);
          const end = full ? TAU : positiveAngle(start + Math.abs(e.sweep));
          add('ELLIPSE', 'AcDbEllipse', [...vertex(10, center), ...vertex(11, major),
            [40, Math.min(e.rx, e.ry) / Math.max(e.rx, e.ry)], [41, start], [42, end]]);
        }
      } else for (const sub of renderShape.subpaths) {
        // The vector renderer uses these operations, not the flattened hit-test points.
        let pen: Point2D | undefined, start: Point2D | undefined;
        const fills = renderShape.paintingOp.includes('fill');
        const close = () => { if (pen && start) { line(pen, start); pen = start; } };
        for (const op of sub.operations) {
          if (op.type === 'move') {
            if (fills) close();
            start = pen = xy(op.point);
          } else if (op.type === 'close') {
            close();
          } else if (!pen) {
            throw new Error('Path operation has no start');
          } else if (op.type === 'line') {
            const p = xy(op.point);
            line(pen, p);
            pen = p;
          } else {
            const p1 = xy(op.p1), p2 = xy(op.p2), p3 = xy(op.p3);
            add('SPLINE', 'AcDbSpline', [[210, 0], [220, 0], [230, 1], [70, 8], [71, 3], [72, 8],
              [73, 4], [74, 0], ...[0, 0, 0, 0, 1, 1, 1, 1].map((k): Pair => [40, k]),
              ...[pen, p1, p2, p3].flatMap(p => vertex(10, p))]);
            pen = p3;
          }
        }
        if (fills || sub.isClosed) close();
      }
      if (staged.length) {
        paths++;
        for (const entity of staged) entities.push(entity);
      } else omitted.invalid++;
    } catch {
      omitted.invalid++;
    }
  }
  const pairs: Pair[] = [
    [0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1015'], [9, '$INSUNITS'], [70, 0],
    [999, 'DocSpace Native CAD: 1 unit = 1 source sheet point, not a calibrated physical dimension.'],
    [0, 'ENDSEC'], [0, 'SECTION'], [2, 'TABLES'],
    [0, 'TABLE'], [2, 'LAYER'], [5, '10'], [100, 'AcDbSymbolTable'], [70, names.size],
  ];
  let nextHandle = 0x100;
  const handle = () => (nextHandle++).toString(16).toUpperCase();
  for (const layer of ['0', ...layers.values()]) pairs.push([0, 'LAYER'], [5, handle()], [330, '10'],
    [100, 'AcDbSymbolTableRecord'], [100, 'AcDbLayerTableRecord'], [2, layer], [70, 0], [62, 7], [6, 'CONTINUOUS']);
  pairs.push([0, 'ENDTAB'], [0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']);
  for (const [kind,...data] of entities) pairs.push(kind, [5, handle()], ...data);
  pairs.push([0, 'ENDSEC'], [0, 'EOF']);
  return { text: pairs.map(([code, value]) => code + '\r\n' + value).join('\r\n') + '\r\n', paths, entities: entities.length, omitted };
}
