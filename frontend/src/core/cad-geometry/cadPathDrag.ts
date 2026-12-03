import { MAX_OFFSET_PT } from './cadProjectCodec';
import type { Point2D } from './types';

export const MIN_DRAG_PX = 4;
export const CAD_NUDGE_STEPS = [0.25, 0.5, 1, 2, 4, 5, 10, 20] as const;
export type CadNudgeStep = typeof CAD_NUDGE_STEPS[number];
export type CadMoveAxis = 'free' | 'x' | 'y';
export interface CadMovePrecision {
  axis: CadMoveAxis;
  snapStep: CadNudgeStep | null;
}
const defaultPrecision: CadMovePrecision = { axis: 'free', snapStep: null };

/** Pointer displacements are CSS pixels; snap project displacements in PDF points, relative to the start. */
export function cadDragTarget(
  start: Point2D, end: Point2D, scale: number, offset: Point2D, precision = defaultPrecision,
): Point2D | null {
  if (![start.x, start.y, end.x, end.y, scale, offset.x, offset.y].every(Number.isFinite) || scale <= 0) return null;
  const dx = precision.axis === 'y' ? 0 : end.x - start.x;
  const dy = precision.axis === 'x' ? 0 : end.y - start.y;
  if (Math.hypot(dx, dy) < MIN_DRAG_PX) return null;

  const step = precision.snapStep;
  const delta = (px: number) => {
    const points = px / scale;
    return step ? Math.sign(points) * Math.round(Math.abs(points) / step) * step
      : Math.round(points * 100) / 100;
  };
  const sx = delta(dx), sy = delta(dy);
  if (!sx && !sy) return null;
  const target = { x: sx ? offset.x + sx : offset.x, y: sy ? offset.y + sy : offset.y };
  if (Math.abs(target.x) > MAX_OFFSET_PT || Math.abs(target.y) > MAX_OFFSET_PT) return null;
  return target;
}
