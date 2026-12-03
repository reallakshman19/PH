import { sceneIntersects, type SceneRect } from './sourceScene';

type Point = { x: number; y: number };

/** Crop the displayed extent (including stroke) to the ported region, not the current camera. */
export function selectionBounds(
  bounds: SceneRect, region: SceneRect, offset: Point, strokeWidth: number,
): SceneRect | null {
  const pad = Math.max(0, strokeWidth) / 2;
  const box = {
    x: bounds.x + offset.x - pad, y: bounds.y + offset.y - pad,
    width: bounds.width + pad * 2, height: bounds.height + pad * 2,
  };
  if (!sceneIntersects(region, box)) return null;
  const x = Math.max(box.x, region.x), y = Math.max(box.y, region.y);
  return {
    x, y,
    width: Math.min(box.x + box.width, region.x + region.width) - x,
    height: Math.min(box.y + box.height, region.y + region.height) - y,
  };
}

export function fitCadSelection(
  target: SceneRect, extent: SceneRect, viewport: { width: number; height: number }, baseScale: number,
): { zoom: number; anchor: Point; focus: Point } | null {
  if (!(viewport.width > 0 && viewport.height > 0 && baseScale > 0)) return null;
  const margin = Math.min(24, viewport.width / 4, viewport.height / 4);
  const zoom = Math.min(
    8,
    (viewport.width - 2 * margin) / (baseScale * Math.max(target.width, 1)),
    (viewport.height - 2 * margin) / (baseScale * Math.max(target.height, 1)),
  );
  return {
    zoom: Math.max(1, zoom),
    anchor: { x: target.x + target.width / 2 - extent.x, y: target.y + target.height / 2 - extent.y },
    focus: { x: viewport.width / 2, y: viewport.height / 2 },
  };
}
