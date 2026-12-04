import type {Point2D} from '../cad-geometry/types';
import {circumcircle3Points} from '../cad-geometry/arcFitting';
import type {CurvePiece,RegionProfile} from './contracts';
import {dist,dot,mergeIntervals,sub} from './geometry';
const angle=(a:Point2D,b:Point2D)=>Math.atan2(a.x*b.y-a.y*b.x,dot(a,b));
/** Reconstitute sampled circular arcs in a single native path. Never infer a physical
 * bend angle or radius from a projected isometric arc. Retain every constituent ID.
 * A sharp corner or an inconsistent curvature remains as its original primitives. */
export function consolidateChordArcs(pieces:readonly CurvePiece[],profile:RegionProfile):CurvePiece[]{
 const byPath=new Map<string,CurvePiece[]>(),out:CurvePiece[]=[];
 for(const p of pieces){const group=byPath.get(p.pathId)??[];group.push(p);byPath.set(p.pathId,group);}
 for(const group of byPath.values()){
  if(group.length<4||group.some(p=>p.curve.kind!=='line'||p.closed||p.clipped||p.dashed||p.style!==group[0].style)){out.push(...group);continue;}
  const lines=group.flatMap(p=>p.curve.kind==='line'?[p.curve.line]:[]);
  if(lines.some((l,i)=>i>0&&dist(lines[i-1].b,l.a)>1e-5)){out.push(...group);continue;}
  const points=[lines[0].a,...lines.map(l=>l.b)];
  const lengths=lines.map(l=>dist(l.a,l.b)).sort((a,b)=>a-b),median=lengths[Math.floor(lengths.length/2)];
  if(median<1e-7||lengths[lengths.length-1]>median*2||lengths[0]<median*.4){out.push(...group);continue;}
  const turns=lines.slice(1).map((l,i)=>angle(sub(lines[i].b,lines[i].a),sub(l.b,l.a)));
  const total=turns.reduce((a,b)=>a+b,0);
  if(Math.abs(total)<15*Math.PI/180||turns.some(t=>Math.abs(t)>35*Math.PI/180||t*Math.sign(total)<-.03)){out.push(...group);continue;}
  const first=points[0],last=points[points.length-1];
  // Shift to local coordinates before fitting to avoid cancellation on large sheets.
  const fitted=circumcircle3Points({x:0,y:0},sub(points[Math.floor(points.length/2)],first),sub(last,first));
  if(!fitted){out.push(...group);continue;}
  const center={x:fitted.center.x+first.x,y:fitted.center.y+first.y},r=fitted.radius;
  const error=Math.max(...points.map(p=>Math.abs(dist(p,center)-r)));
  const sweep=points.slice(1).reduce((s,p,i)=>s+angle(sub(points[i],center),sub(p,center)),0);
  if(error>Math.min(profile.tolerancePt,median*.25)||Math.abs(sweep)>Math.PI*1.001||Math.abs(sweep)<20*Math.PI/180){out.push(...group);continue;}
  const memberIntervals=mergeIntervals(group.flatMap(p=>p.memberIntervals??(p.interval?[p.interval]:[])));
  out.push({...group[0],id:JSON.stringify(['chord-arc',...group.map(p=>p.id)]),memberIds:group.flatMap(p=>p.memberIds??[p.id]),...(memberIntervals.length?{memberIntervals}:{}),curve:{kind:'ellipse',ellipse:{center,rx:r,ry:r,rotation:0,start:Math.atan2(first.y-center.y,first.x-center.x),sweep}}});
 }
 return out;
}
