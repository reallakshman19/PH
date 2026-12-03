import type { Point2D } from '@/core/cad-geometry/types';
import type { SceneRect } from '@/core/cad-geometry/sourceScene';

export type PlanSpan = readonly [Point2D,Point2D];
export interface PlanWitness {
  span: PlanSpan;
  printedMm: number;
}
export interface PlanCalibration {
  mmPerPoint: number;
  scaleDenominator: number;
  witnessMmPerPoint: readonly [number,number];
  differencePercent: number;
  includedAngleDegrees: number;
}

export const MAX_WITNESS_DISAGREEMENT_PERCENT = 2;
const MIN_WITNESS_LENGTH_PT = 10;
export function insidePlan(point: Point2D, box: SceneRect): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= box.x
    && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
}

export function planBox(span: PlanSpan, view: SceneRect): SceneRect {
  const [a,b] = span;
  if (!insidePlan(a,view) || !insidePlan(b,view) || Math.abs(a.x-b.x)<16 || Math.abs(a.y-b.y)<16) {
    throw new Error('Pick opposite corners of a plan area within the PDF view.');
  }
  return { x:Math.min(a.x,b.x), y:Math.min(a.y,b.y), width:Math.abs(a.x-b.x), height:Math.abs(a.y-b.y) };
}

export function parsePrintedMm(input: string): number {
  if (!/^\d+(\.\d+)?$/.test(input.trim())) throw new Error('Enter the printed dimension in millimetres, without a unit or separator.');
  const mm = Number(input);
  if (!Number.isFinite(mm) || mm <= 0 || mm > 100_000_000) throw new Error('Enter a positive printed dimension in millimetres.');
  return mm;
}
function vector(span: PlanSpan) {
  const [a,b] = span;
  return {x:b.x-a.x,y:b.y-a.y};
}
function norm(span: PlanSpan) { const v=vector(span);return Math.hypot(v.x,v.y); }

export function fitPlanCalibration(box: SceneRect, a: PlanWitness, b: PlanWitness): PlanCalibration {
  const factors = [a,b].map(w => {
    const length = norm(w.span);
    if (!w.span.every(p=>insidePlan(p,box)) || length < MIN_WITNESS_LENGTH_PT
       || !Number.isFinite(w.printedMm) || w.printedMm <= 0 || w.printedMm > 100_000_000) {
      throw new Error('Each witness needs a valid printed value and two distinct endpoints within the selected plan.');
    }
    return w.printedMm/length;
  }) as [number,number];
  const x=vector(a.span),y=vector(b.span);
  const cosine=Math.abs((x.x*y.x+x.y*y.y)/(norm(a.span)*norm(b.span)));
  const includedAngleDegrees=Math.acos(Math.min(1,cosine))*180/Math.PI;
  if (includedAngleDegrees < 75) throw new Error('Use two printed dimensions in nearly perpendicular directions (at least 75° apart).');
  // One uniform scale. Do not compensate for inconsistent axes by inventing a distortion.
  const mmPerPoint=(factors[0]+factors[1])/2;
  const differencePercent=(Math.abs(factors[0]-factors[1])/mmPerPoint)*100;
  if (differencePercent > MAX_WITNESS_DISAGREEMENT_PERCENT) {
    throw new Error(`Printed dimensions disagree by ${differencePercent.toFixed(2)}% (maximum 2%). Check the selected view and endpoints.`);
  }
  return { mmPerPoint, scaleDenominator:mmPerPoint*72/25.4, witnessMmPerPoint:factors, differencePercent, includedAngleDegrees };
}

export function measurePlanSpan(box: SceneRect, fit: PlanCalibration, span: PlanSpan): number {
  if (!span.every(p=>insidePlan(p,box)) || norm(span) <= 0) throw new Error('Measure between two distinct points inside the calibrated plan.');
  return norm(span)*fit.mmPerPoint;
}
