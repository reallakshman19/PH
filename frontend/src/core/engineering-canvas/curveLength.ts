import {cubicBezierDerivative} from '../cad-geometry/arcFitting';
import type {PathSegment} from './curveIntersections';

export interface CurveLengthResult {length:number; approximate:boolean; estimatedError:number; converged:boolean}
/** Adaptive quadrature on the original derivative, never a chord-count
 * approximation. Bounded depth; retain the available estimate with a warning
 * rather than claim exactness. Error is an estimate, not a certified bound. */
export function measureCurveLength(segment:PathSegment):CurveLengthResult|undefined{
  if(segment.kind==='line'){
    const {a,b}=segment.line,length=Math.hypot(b.x-a.x,b.y-a.y);
    return Number.isFinite(length)?{length,approximate:false,estimatedError:0,converged:true}:undefined;
  }
  if(segment.kind==='ellipse'){
    const e=segment.ellipse;
    if(![e.rx,e.ry,e.start,e.sweep].every(Number.isFinite)||e.rx<=0||e.ry<=0)return;
    if(e.rx===e.ry){const length=Math.abs(e.sweep)*e.rx;return Number.isFinite(length)?{length,approximate:false,estimatedError:0,converged:true}:undefined;}
  }
  const speed=(t:number)=>{
    if(segment.kind==='cubic'){
      const d=cubicBezierDerivative(segment.cubic,t);return Math.hypot(d.x,d.y);
    }
    const e=segment.ellipse,angle=e.start+t*e.sweep;
    return Math.abs(e.sweep)*Math.hypot(e.rx*Math.sin(angle),e.ry*Math.cos(angle));
  };
  const simpson=(a:number,b:number,fa:number,fm:number,fb:number)=>(b-a)*(fa/6+2*fm/3+fb/6);
  let total=0,error=0,converged=true;
  // Initial panels avoid aliasing symmetric ellipses and cubic speed extrema.
  for(let i=0;i<8;i++){
    const a=i/8,b=(i+1)/8,fa=speed(a),fb=speed(b),fm=speed((a+b)/2);
    if(![fa,fb,fm].every(Number.isFinite))return;
    const initial=simpson(a,b,fa,fm,fb),tol=Math.max(Number.MIN_VALUE,Math.max(fa,fm,fb)*1e-10/8);
    const integrate=(l:number,h:number,f0:number,fc:number,f1:number,previous:number,budget:number,depth:number):void=>{
      const mid=(l+h)/2,fl=speed((l+mid)/2),fr=speed((mid+h)/2);
      const left=simpson(l,mid,f0,fl,fc),right=simpson(mid,h,fc,fr,f1),delta=left+right-previous;
      if(!Number.isFinite(delta)){total=NaN;converged=false;return;}
      const err=Math.abs(delta)/15;
      if(err<=budget||depth===0){
        total+=Math.max(0,left+right+delta/15);error+=err;
        if(err>budget)converged=false;return;
      }
      integrate(l,mid,f0,fl,fc,left,budget/2,depth-1);
      integrate(mid,h,fc,fr,f1,right,budget/2,depth-1);
    };
    integrate(a,b,fa,fm,fb,initial,tol,10);
  }
  return Number.isFinite(total)&&Number.isFinite(error)?{length:total,approximate:true,estimatedError:error,converged}:undefined;
}
