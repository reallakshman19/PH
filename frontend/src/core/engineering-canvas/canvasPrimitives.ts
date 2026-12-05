import { buildPath } from './buildCanvasPath';
import type { CadContent } from './cadContent';
import type { SourceScenePath } from '../cad-geometry/sourceScene';
import type { WeightedCache } from './weightedCache';

export type ClipPathShape = NonNullable<SourceScenePath['clips']>[number];
export type CachedPath = { dx: number; dy: number; path: Path2D };

// Clip coordinates belong to the source page, not to a moved CAD entity.
const clipCache = new WeakMap<ClipPathShape, Path2D>();

/** Returns a cached Path2D for a clip polygon/path shape. */
export function clipPath(clip: ClipPathShape): Path2D {
  let path = clipCache.get(clip);
  if (!path) {
    path = buildPath(clip, 0, 0);
    clipCache.set(clip, path);
  }
  return path;
}

/** Applies CAD line cap, join, miter, and dash state to a 2D context. */
export function applyStrokeState(ctx: CanvasRenderingContext2D, shape: SourceScenePath): void {
  ctx.lineCap = shape.lineCap ?? 'butt';
  ctx.lineJoin = shape.lineJoin ?? 'miter';
  ctx.miterLimit = shape.miterLimit ?? 10;
  ctx.setLineDash(shape.dashArray ?? []);
  ctx.lineDashOffset = shape.dashPhase ?? 0;
}

/** Returns a cached translated Path2D for a SourceScenePath, bounded by WeightedCache weight. */
export function cachedPath(
  cache: WeightedCache<SourceScenePath, CachedPath>,
  shape: SourceScenePath,
  dx: number,
  dy: number,
): Path2D {
  const prior = cache.get(shape);
  if (prior?.dx === dx && prior.dy === dy) return prior.path;
  const path = buildPath(shape, dx, dy);
  const weight = 4 + shape.subpaths.reduce((n, s) => n + s.operations.length * 3, 0);
  cache.set(shape, { dx, dy, path }, weight);
  return path;
}

/** Resizes a canvas backing store to physical DPR (bounded cleanly) and clears it. */
export function prepareSurface(
  node: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): number {
  const dpr = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(8_000_000 / Math.max(1, width * height)));
  const w = Math.max(1, Math.ceil(width * dpr));
  const h = Math.max(1, Math.ceil(height * dpr));
  if (node.width !== w) node.width = w;
  if (node.height !== h) node.height = h;
  ctx.resetTransform();
  ctx.clearRect(0, 0, w, h);
  return dpr;
}

/** Synchronizes loaded HTMLImageElement instances for image CadContent items. */
export function syncContentImages(
  cache: Map<string, HTMLImageElement>,
  contents: readonly (CadContent | undefined)[],
  onLoad: () => void,
): () => void {
  const wanted = new Set(contents.flatMap((c) => (c?.kind === 'image' ? [c.png] : [])));
  for (const key of cache.keys()) {
    if (!wanted.has(key)) cache.delete(key);
  }
  const pending: HTMLImageElement[] = [];
  for (const key of wanted) {
    let img = cache.get(key);
    if (!img) {
      img = new Image();
      cache.set(key, img);
      img.src = key;
    }
    if (!img.complete) {
      img.onload = onLoad;
      img.onerror = onLoad;
      pending.push(img);
    }
  }
  return () => {
    for (const img of pending) {
      img.onload = null;
      img.onerror = null;
    }
  };
}

/** Draws native CadContent (text, ruled table, or raster image crop) onto a Canvas2D context. */
export function drawContent(
  ctx: CanvasRenderingContext2D,
  c: CadContent,
  dx: number,
  dy: number,
  images: ReadonlyMap<string, HTMLImageElement>,
): void {
  ctx.save();
  ctx.translate(dx, dy);
  ctx.transform(...c.matrix);
  ctx.beginPath();
  ctx.rect(0, 0, c.width, c.height);
  ctx.clip();
  ctx.fillStyle = '#111111';
  ctx.textBaseline = 'middle';
  const text = (value: string, x: number, y: number, w: number, h: number) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    const lines = value.split(/\r?\n/);
    const size = Math.max(0.1, (h / Math.max(1, lines.length)) * 0.75);
    ctx.font = `${size}px sans-serif`;
    lines.forEach((line, i) => ctx.fillText(line, x + w * 0.02, y + ((i + 0.5) * h) / lines.length, w * 0.96));
    ctx.restore();
  };
  if (c.kind === 'text') text(c.text, 0, 0, c.width, c.height);
  else if (c.kind === 'table') {
    ctx.strokeStyle = '#555555';
    ctx.lineWidth = 0.5;
    for (const cell of c.cells) {
      const r = cell.rect;
      ctx.strokeRect(r.x, r.y, r.width, r.height);
      text(cell.text, r.x, r.y, r.width, r.height);
    }
  } else {
    const image = images.get(c.png);
    if (image?.complete && image.naturalWidth) ctx.drawImage(image, 0, 0, c.width, c.height);
    else {
      ctx.fillStyle = '#eeeeee';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = '#555555';
      text('Image', 0, 0, c.width, c.height);
    }
  }
  ctx.restore();
}

export interface DrawSourceShapeOptions {
  dx?: number;
  dy?: number;
  scale: number;
  selected?: boolean;
  selectedColor?: string;
  selectedWidthPx?: number;
  overrideColor?: string;
  defaultStrokeColor?: string;
  defaultFillColor?: string;
  alphaScale?: number;
  minStrokePx?: number;
  images: ReadonlyMap<string, HTMLImageElement>;
}

/** Draws a SourceScenePath (vector fill/stroke or native CadContent) with clips and stroke styling. */
export function drawSourcePath(
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  shape: SourceScenePath,
  opts: DrawSourceShapeOptions,
): void {
  const dx = opts.dx ?? 0;
  const dy = opts.dy ?? 0;
  const alphaScale = opts.alphaScale ?? 1;
  const selectedColor = opts.selectedColor ?? '#be123c';
  const minStrokePx = opts.minStrokePx ?? 0.2;
  const selectedWidthPx = opts.selectedWidthPx ?? 2;

  ctx.save();
  for (const clip of shape.clips ?? []) ctx.clip(clipPath(clip), clip.rule);
  if (shape.content) {
    if (alphaScale !== 1) ctx.globalAlpha *= alphaScale;
    drawContent(ctx, shape.content, dx, dy, opts.images);
    if (opts.selected) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = selectedColor;
      ctx.lineWidth = Math.max(selectedWidthPx, 1.5) / opts.scale;
      ctx.stroke(path);
    }
    ctx.restore();
    return;
  }
  const op = shape.paintingOp;
  const color = opts.selected ? selectedColor : opts.overrideColor;
  if (op.includes('fill')) {
    ctx.globalAlpha = (shape.fillAlpha ?? 1) * alphaScale;
    ctx.fillStyle = color ?? shape.fillColor ?? opts.defaultFillColor ?? '#111';
    ctx.fill(path, op.includes('even-odd') ? 'evenodd' : 'nonzero');
  }
  if (op.includes('stroke') || opts.selected) {
    ctx.strokeStyle = color ?? shape.strokeColor ?? opts.defaultStrokeColor ?? '#111';
    ctx.lineWidth = opts.selected
      ? Math.max(selectedWidthPx / opts.scale, shape.strokeWidth)
      : Math.max(minStrokePx / opts.scale, shape.strokeWidth);
    ctx.globalAlpha = opts.selected ? 1 : (shape.strokeAlpha ?? 1) * alphaScale;
    applyStrokeState(ctx, shape);
    ctx.stroke(path);
  }
  ctx.restore();
}

/** Tests whether point (x, y) hits a rendered SourceScenePath respecting clips, fills, and strokes. */
export function hitTestSourcePath(
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  shape: SourceScenePath,
  x: number,
  y: number,
  scale: number,
  minHitPx = 4,
): boolean {
  if (shape.clips?.some((clip) => !ctx.isPointInPath(clipPath(clip), x, y, clip.rule))) return false;
  if (shape.content) {
    return ctx.isPointInPath(path, x, y, 'nonzero');
  }
  applyStrokeState(ctx, shape);
  ctx.lineWidth = Math.max(shape.strokeWidth, minHitPx / scale);
  if (
    shape.paintingOp.includes('fill') &&
    (shape.fillAlpha ?? 1) > 0 &&
    ctx.isPointInPath(path, x, y, shape.paintingOp.includes('even-odd') ? 'evenodd' : 'nonzero')
  ) {
    return true;
  }
  return (
    shape.paintingOp.includes('stroke') &&
    (shape.strokeAlpha ?? 1) > 0 &&
    ctx.isPointInStroke(path, x, y)
  );
}
