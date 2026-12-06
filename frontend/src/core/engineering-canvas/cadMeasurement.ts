import type {ScaleCalibration} from '../annotations/calibration';
import {computeRealWorldDistance,computePolygonArea, isUsableScaleCalibration} from '../annotations/calibration';
import type {SceneRect} from '../cad-geometry/sourceScene';
import type {NativePathEntity} from './pathScene';
import {pathGeometryBounds} from './pathBounds';
import {insidePlan,fitPlanCalibration} from '../scaled-plan/planCalibration';
import {isScaledPlanRegion,type SourceRegion} from '../engineering-workspace/sourceRegions';
import {TAU} from './analyticEllipse';
import {pathSegments} from './curveIntersections';
import {measureCurveLength} from './curveLength';

export interface CadMeasurement {length?:number;area?:number;kind:'straight-path'|'circle'|'arc'|'ellipse'|'curved-path'; approximate?:boolean; lengthEstimatedError?:number; warnings?:string[];}
export function calibrationForRegion(region:SourceRegion|undefined):ScaleCalibration|undefined{
  if(!region||!isScaledPlanRegion(region)||!region.calibration)return undefined;
  try {
    const fit=fitPlanCalibration(region.rect,...region.calibration);
    return {scaleRatio:fit.scaleDenominator,unit:'mm',precision:1};
  } catch { return undefined; }
}
export function measureCadEntity(entity:NativePathEntity,scope:SceneRect,calibration:ScaleCalibration):CadMeasurement|undefined{
  const {renderShape:shape,dx,dy}=entity;
  // A content pick envelope and a clipped path are not complete measured geometry.
  if(shape.content||shape.clips?.length||!isUsableScaleCalibration(calibration))return undefined;
  const b=pathGeometryBounds(shape);
  if(!b||!insidePlan({x:b.x+dx,y:b.y+dy},scope)||!insidePlan({x:b.x+b.width+dx,y:b.y+b.height+dy},scope))return undefined;
  const unit=computeRealWorldDistance({x:0,y:0},{x:1,y:0},calibration);
  if(shape.analytic){
    const e=shape.analytic,full=Math.abs(e.sweep)>=TAU-1e-12,circular=Math.abs(e.rx-e.ry)<=Math.max(e.rx,e.ry)*1e-12;
    if(circular)return {kind:full?'circle':'arc',length:Math.abs(e.sweep)*e.rx*unit,...(full?{area:Math.PI*(e.rx*unit)**2}:{})};
    const measured=measureCurveLength({kind:'ellipse',ellipse:e});
    if(!measured)return undefined;
    return {kind:full?'ellipse':'arc',length:measured.length*unit,approximate:measured.approximate,lengthEstimatedError:measured.estimatedError*unit,
      ...(full?{area:Math.PI*e.rx*e.ry*unit*unit}:{}),...(!measured.converged?{warnings:['Length integration reached its refinement limit.']}: {})};
  }
  const hasCurves=shape.subpaths.some(sub=>sub.operations.some(op=>op.type==='curve'));
  if(hasCurves||shape.subpaths.length>1){
    let length=0,error=0,approximate=false,converged=true,count=0;
    for(const segment of pathSegments(shape)){
      const measured=measureCurveLength(segment);if(!measured)return undefined;
      length+=measured.length;error+=measured.estimatedError;approximate||=measured.approximate;converged&&=measured.converged;count++;
    }
    if(!count||!Number.isFinite(length*unit))return undefined;
    return {kind:hasCurves?'curved-path':'straight-path',length:length*unit,approximate,lengthEstimatedError:error*unit,
      ...(!converged?{warnings:['Length integration reached its refinement limit.']}: {})};
  }
  if(shape.subpaths.length!==1)return undefined;
  const sub=shape.subpaths[0];
  if(sub.operations[0]?.type!=='move'||sub.operations.some((op,i)=>i>0&&op.type!=='line'&&op.type!=='close'))return undefined;
  const vertices=sub.operations.flatMap(op=>op.type==='move'||op.type==='line'?[{x:op.point.x+dx,y:op.point.y+dy}]:[]);
  if(vertices.length<2)return undefined;
  let length=0;
  for(let i=1;i<vertices.length;i++)length+=computeRealWorldDistance(vertices[i-1],vertices[i],calibration);
  if(sub.isClosed)length+=computeRealWorldDistance(vertices[vertices.length-1],vertices[0],calibration);
  // Reuse existing polygon area convention (absolute signed shoelace area).
  return {kind:'straight-path',length,...(sub.isClosed&&vertices.length>=3?{area:computePolygonArea(vertices,calibration)}:{})};
}

/** Drawing-space measurements are explicitly separated from physical quantities.
 * No scale is inferred and MTO/pipe exports continue using calibrated APIs. */
export interface CadDisplayMeasurement extends CadMeasurement {
  basis:'physical'|'drawing'; unit:ScaleCalibration['unit']|'pt';
}
export function measureCadEntityForDisplay(entity:NativePathEntity,scope:SceneRect,calibration?:ScaleCalibration):CadDisplayMeasurement|undefined {
  const physical=isUsableScaleCalibration(calibration);
  const measured=measureCadEntity(entity,scope,physical?calibration:{scaleRatio:72/25.4,unit:'mm',precision:2});
  return measured?{...measured,basis:physical?'physical':'drawing',unit:physical?calibration.unit:'pt'}:undefined;
}
export function measureCadSpanForDisplay(a:{x:number;y:number},b:{x:number;y:number},calibration?:ScaleCalibration) {
  return isUsableScaleCalibration(calibration)
    ? {value:computeRealWorldDistance(a,b,calibration),unit:calibration.unit,basis:'physical' as const,precision:calibration.precision}
    : {value:Math.hypot(b.x-a.x,b.y-a.y),unit:'pt' as const,basis:'drawing' as const,precision:2};
}
