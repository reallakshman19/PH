import type {Point2D} from '../cad-geometry/types';
import {fitPlanCalibration} from '../scaled-plan/planCalibration';
import type {RegionResult,Route} from './contracts';
import {pointAt,sub,dot,dist,curveLength} from './geometry';

export type Axis='x'|'y'|'z';
export type PartialPoint3={x?:number;y?:number;z?:number};
export type AxisProjection=Record<Axis,Point2D>;
export interface SpatialOptions {
  /** Physical mm per sheet point, used only for explicitly scaled orthographic views. */
  mmPerPt?:number;
  sheetOrigin?:Point2D;
  modelOrigin?:PartialPoint3;
  horizontalAxis?:'x'|'y';
  rotationRad?:number;
  isoAxes?:AxisProjection;
  /** Written physical lengths associated with stable route IDs. */
  routeLengthsMm?:Readonly<Record<string,number|undefined>>;
}
export interface SpatialRoute {
  routeId:string; start:PartialPoint3;end:PartialPoint3;
  axisCandidate?:Axis; directionSign?:1|-1;
  deltaMm?:PartialPoint3;lengthMm?:number;
}
export interface SpatialResult {routes:SpatialRoute[];axes?:AxisProjection;notes:string[];planeBasis?:{x:{x:number;y:number;z:number};y:{x:number;y:number;z:number};mmPerPt:number}}
const axes=['x','y','z'] as const;
const unit=(p:Point2D)=>{const n=Math.hypot(p.x,p.y);return n>1e-10?{x:p.x/n,y:p.y/n}:undefined;};
const valid=(n:number|undefined):n is number=>n!==undefined&&Number.isFinite(n)&&n>0;
/** Estimate unlabeled dominant unoriented directions. Do not assign plant axis signs from appearance alone. */
export function dominantDirections(routes:readonly Route[]):{angleRad:number;weight:number}[]{
  const bins=Array.from({length:180},()=>0);
  for(const r of routes){
    if(r.curve.kind!=='line')continue;
    const {a,b}=r.curve.line,d=sub(b,a),angle=(Math.atan2(d.y,d.x)*180/Math.PI+180)%180;
    bins[Math.round(angle)%180]+=dist(a,b);
  }
  const peaks:{angleRad:number;weight:number}[]=[];
  for(let j=0;j<3;j++){
    let best=-1,weight=0;
    for(let i=0;i<180;i++){
      let w=0;for(let k=-3;k<=3;k++)w+=bins[(i+k+180)%180];
      if(w>weight){best=i;weight=w;}
    }
    if(best<0||!weight)break;
    let x=0,y=0;
    for(let k=-3;k<=3;k++){const i=(best+k+180)%180,t=i*Math.PI/180;x+=bins[i]*Math.cos(2*t);y+=bins[i]*Math.sin(2*t);}
    const angle=(Math.atan2(y,x)/2+Math.PI)%Math.PI;
    peaks.push({angleRad:angle,weight});
    for(let k=-10;k<=10;k++)bins[(best+k+180)%180]=0;
  }
  return peaks;
}
function scaleFor(result:RegionResult,options:SpatialOptions):number|undefined{
  if(result.profile.scale!=='scaled'||(result.profile.view==='isometric'||result.profile.view==='schematic'))return;
  if(valid(options.mmPerPt))return options.mmPerPt;
  const {region}=result.acquired.input;
  if(region.calibration){
    try{
      // Reuse the established scale fit; derive scale from a measured witness.
      const fit=fitPlanCalibration(region.rect,...region.calibration);
      return fit.mmPerPoint;
    }catch{/* Keep coordinates unspecified if the current witness fit is not usable. */}
  }
}
export function interpretSpatial(result:RegionResult,options:SpatialOptions={}):SpatialResult{
  if(result.profile.view==='assembly-section')return {routes:[],notes:['Assembly section linework has no physical XYZ.']};
  if(result.profile.view==='section')return {routes:[],notes:['Section evidence has no physical XYZ.']};
  if(result.profile.view==='schematic')return {routes:result.routes.map(r=>({routeId:r.id,start:{},end:{}})),notes:['Logical schematic; physical XYZ is not inferred.']};
  const notes:string[]=[],scale=scaleFor(result,options),view=result.profile.view;
  const origin=options.sheetOrigin??{x:result.acquired.input.region.rect.x,y:result.acquired.input.region.rect.y};
  const base=options.modelOrigin??{},rotation=options.rotationRad??0,c=Math.cos(rotation),s=Math.sin(rotation);
  const plane=(p:Point2D):PartialPoint3=>{
    if(!scale||view==='isometric')return {};
    const d=sub(p,origin),h=(d.x*c+d.y*s)*scale,v=(d.x*s-d.y*c)*scale;
    if(view==='plan')return {x:(base.x??0)+h,y:(base.y??0)+v,...(base.z!==undefined?{z:base.z}:{})};
    return options.horizontalAxis==='y'?{y:(base.y??0)+h,z:(base.z??0)+v,...(base.x!==undefined?{x:base.x}:{})}:
      {x:(base.x??0)+h,z:(base.z??0)+v,...(base.y!==undefined?{y:base.y}:{})};
  };
  if(!scale&&view!=='isometric')notes.push('No physical scale: drawing coordinates remain available.');
  if(view==='isometric'&&!options.isoAxes)notes.push('ISO axes can be suggested from dominant directions; plant orientation is unspecified.');
  const routes=result.routes.map((r):SpatialRoute=>{
    const a=pointAt(r.curve,0),b=pointAt(r.curve,1),written=options.routeLengthsMm?.[r.id];
    const out:SpatialRoute={routeId:r.id,start:plane(a),end:plane(b)};
    if(valid(written))out.lengthMm=written;
    else if(scale&&r.curve.kind==='line')out.lengthMm=curveLength(r.curve)*scale;
    if(view==='isometric'&&options.isoAxes&&r.curve.kind==='line'){
      const d=unit(sub(b,a));
      if(d){
        const ranked=axes.flatMap(axis=>{const u=unit(options.isoAxes![axis]);return u?[{axis,cos:dot(d,u)}]:[];}).sort((a,b)=>Math.abs(b.cos)-Math.abs(a.cos));
        if(ranked[0]&&Math.abs(ranked[0].cos)>=Math.cos(5*Math.PI/180)&&(!ranked[1]||Math.abs(ranked[0].cos)-Math.abs(ranked[1].cos)>.02)){
          out.axisCandidate=ranked[0].axis;out.directionSign=ranked[0].cos>=0?1:-1;
          if(valid(written))out.deltaMm={x:0,y:0,z:0,[out.axisCandidate]:written*out.directionSign};
        }
      }
    }
    return out;
  });
  const direction=(h:number,v:number)=>view==='plan'?{x:h,y:v,z:0}:options.horizontalAxis==='y'?{x:0,y:h,z:v}:{x:h,y:0,z:v};
  const planeBasis=scale?{x:direction(c*scale,s*scale),y:direction(s*scale,-c*scale),mmPerPt:scale}:undefined;
  return {routes,axes:options.isoAxes,notes,planeBasis};
}
