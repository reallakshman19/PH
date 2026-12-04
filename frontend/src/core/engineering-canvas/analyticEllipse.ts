import type { AffineMatrix2D,CadAnalyticEllipse,CadPathSubpath,Point2D } from '../cad-geometry/types';
import type { SceneRect } from '../cad-geometry/sourceScene';
import { transformPoint } from '../cad-geometry/matrix';

export const TAU=2*Math.PI;
const positive=(angle:number)=>((angle%TAU)+TAU)%TAU;
export function ellipsePoint(e:CadAnalyticEllipse,t:number):Point2D {
  const c=Math.cos(e.rotation),s=Math.sin(e.rotation);
  const x=e.rx*Math.cos(t),y=e.ry*Math.sin(t);
  return {x:e.center.x+c*x-s*y,y:e.center.y+s*x+c*y};
}
function ellipseDerivative(e:CadAnalyticEllipse,t:number):Point2D {
  const c=Math.cos(e.rotation),s=Math.sin(e.rotation);
  const x=-e.rx*Math.sin(t),y=e.ry*Math.cos(t);
  return {x:c*x-s*y,y:s*x+c*y};
}
export function ellipseContainsAngle(e:CadAnalyticEllipse,t:number):boolean {
  return Math.abs(e.sweep)>=TAU-1e-12 ||
    (e.sweep>0?positive(t-e.start):positive(e.start-t))<=Math.abs(e.sweep)+1e-12;
}
export function ellipseBounds(e:CadAnalyticEllipse):SceneRect {
  const c=Math.cos(e.rotation),s=Math.sin(e.rotation);
  if(Math.abs(e.sweep)>=TAU-1e-12){
    const x=Math.hypot(e.rx*c,e.ry*s),y=Math.hypot(e.rx*s,e.ry*c);
    return {x:e.center.x-x,y:e.center.y-y,width:2*x,height:2*y};
  }
  const tx=Math.atan2(-e.ry*s,e.rx*c),ty=Math.atan2(e.ry*c,e.rx*s);
  const angles=[e.start,e.start+e.sweep,...[tx,tx+Math.PI,ty,ty+Math.PI].filter(t=>ellipseContainsAngle(e,t))];
  const p=angles.map(t=>ellipsePoint(e,t));
  const x=Math.min(...p.map(v=>v.x)),y=Math.min(...p.map(v=>v.y));
  return {x,y,width:Math.max(...p.map(v=>v.x))-x,height:Math.max(...p.map(v=>v.y))-y};
}
export function parseAnalyticEllipse(value:unknown):CadAnalyticEllipse {
  if(!value||typeof value!=='object')throw Error('Invalid analytic CAD geometry.');
  const e=value as Partial<CadAnalyticEllipse>;
  if(!e.center||typeof e.center.x!=='number'||typeof e.center.y!=='number'||
    !Number.isFinite(e.center.x)||!Number.isFinite(e.center.y)||
    typeof e.rx!=='number'||typeof e.ry!=='number'||!Number.isFinite(e.rx)||!Number.isFinite(e.ry)||e.rx<=0||e.ry<=0||
    typeof e.rotation!=='number'||!Number.isFinite(e.rotation)||typeof e.start!=='number'||!Number.isFinite(e.start)||
    typeof e.sweep!=='number'||!Number.isFinite(e.sweep)||Math.abs(e.sweep)<=1e-12||Math.abs(e.sweep)>TAU+1e-12)
    throw Error('Invalid analytic ellipse parameters.');
  return {center:{x:e.center.x,y:e.center.y},rx:e.rx,ry:e.ry,rotation:e.rotation%TAU,start:e.start%TAU,
    sweep:Math.sign(e.sweep)*Math.min(TAU,Math.abs(e.sweep))};
}
/** Compatibility projection only. Exact render, bounds and snaps consume the analytic parameters. */
export function ellipseSubpath(e:CadAnalyticEllipse):CadPathSubpath {
  const count=Math.ceil(Math.abs(e.sweep)/(Math.PI/2)),step=e.sweep/count;
  const first=ellipsePoint(e,e.start);
  const operations:CadPathSubpath['operations']=[{type:'move',point:first}],points=[first];
  for(let i=0;i<count;i++){
    const a=e.start+i*step,b=a+step,k=4/3*Math.tan(step/4);
    const p0=ellipsePoint(e,a),p3=ellipsePoint(e,b),da=ellipseDerivative(e,a),db=ellipseDerivative(e,b);
    const p1={x:p0.x+k*da.x,y:p0.y+k*da.y},p2={x:p3.x-k*db.x,y:p3.y-k*db.y};
    operations.push({type:'curve',p1,p2,p3});points.push(p1,p2,p3);
  }
  const isClosed=Math.abs(e.sweep)>=TAU-1e-12;
  if(isClosed)operations.push({type:'close'});
  return {points,operations,isClosed};
}
export function transformEllipse(e:CadAnalyticEllipse,m:AffineMatrix2D):CadAnalyticEllipse {
  const [a,b,c,d]=m,scale=Math.hypot(a,b),u=Math.cos(e.rotation),v=Math.sin(e.rotation);
  const reflected=a*d-b*c<0;
  return parseAnalyticEllipse({center:transformPoint(e.center,m),rx:e.rx*scale,ry:e.ry*scale,
    rotation:Math.atan2(b*u+d*v,a*u+c*v),start:reflected?-e.start:e.start,sweep:reflected?-e.sweep:e.sweep});
}
/** Circle arc defined by center, radius/start point and end direction. */
export function circleArc(center:Point2D,start:Point2D,end:Point2D):CadAnalyticEllipse {
  const radius=Math.hypot(start.x-center.x,start.y-center.y);
  const a=Math.atan2(start.y-center.y,start.x-center.x);
  if(end.x===center.x&&end.y===center.y)throw Error('Arc end direction must differ from center.');
  const b=Math.atan2(end.y-center.y,end.x-center.x);
  const sweep=positive(b-a);
  return parseAnalyticEllipse({center,rx:radius,ry:radius,rotation:0,start:a,sweep});
}
/** Tangents from an external point in normalized ellipse coordinates. */
export function ellipseTangents(e:CadAnalyticEllipse,origin:Point2D):Point2D[] {
  const dx=origin.x-e.center.x,dy=origin.y-e.center.y,c=Math.cos(e.rotation),s=Math.sin(e.rotation);
  const u=(c*dx+s*dy)/e.rx,v=(-s*dx+c*dy)/e.ry,r=Math.hypot(u,v);
  if(r<1||!Number.isFinite(r))return [];
  const a=Math.atan2(v,u),delta=Math.acos(Math.min(1,1/r));
  return [...new Set([a-delta,a+delta])].filter(t=>ellipseContainsAngle(e,t)).map(t=>ellipsePoint(e,t));
}
