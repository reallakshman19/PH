import {fitArcToBezier} from '../cad-geometry/arcFitting';
import type {Point2D} from '../cad-geometry/types';
import type {Route} from './contracts';
import type {EngineeringTopology,RouteAttributes} from './topology';
import {pointAt,dist,dot,sub} from './geometry';

export type ComponentKind='pipe'|'elbow'|'tee'|'reducer'|'flange'|'valve'|'support'|'unknown';
export interface Component {id:string;kind:ComponentKind;routeIds:readonly string[];nodeIds:readonly string[];point?:Point2D;angleDeg?:number;projectedAngleDeg?:number;attributes:RouteAttributes;graphicalEndWidthsPt?:readonly [number,number]}
export interface SymbolTemplate {id:string;kind:ComponentKind;ports:number;segments:readonly {a:Point2D;b:Point2D}[]}
export interface SymbolShape {id:string;ports:number;segments:readonly {a:Point2D;b:Point2D}[]}
const angle=(a:Point2D,b:Point2D)=>Math.acos(Math.max(-1,Math.min(1,dot(a,b)/(Math.hypot(a.x,a.y)*Math.hypot(b.x,b.y)))))*180/Math.PI;
/** Rotation/scale/translation invariant signature of normalized pairwise endpoint distances.
 * A template match remains a candidate; geometry and attributes are always editable.
 */
function signature(s:SymbolShape):number[]{
  const points=s.segments.flatMap(e=>[e.a,e.b]),lengths:number[]=[];
  for(let i=0;i<points.length;i++)for(let j=i+1;j<points.length;j++)lengths.push(dist(points[i],points[j]));
  const max=Math.max(0,...lengths);return max?lengths.sort((a,b)=>a-b).map(v=>v/max):[];
}
export function matchSymbols(shape:SymbolShape,templates:readonly SymbolTemplate[]){
  const a=signature(shape);
  return templates.filter(t=>t.ports===shape.ports&&t.segments.length===shape.segments.length).flatMap(t=>{
    const b=signature(t);if(!a.length||a.length!==b.length)return [];
    const error=Math.sqrt(a.reduce((sum,v,i)=>sum+(v-b[i])**2,0)/a.length);
    return [{templateId:t.id,kind:t.kind,error}];
  }).sort((a,b)=>a.error-b.error||a.templateId.localeCompare(b.templateId));
}
export function recognizeComponents(routes:readonly Route[],topology:EngineeringTopology,attributes:Readonly<Record<string,RouteAttributes>>={}):Component[]{
  const components:Component[]=[],byId=new Map(routes.map(r=>[r.id,r])),edges=new Map(topology.graph.edges.map(e=>[e.routeId,e]));
  for(const r of routes){
    let kind:ComponentKind=r.componentHint??'pipe',angleDeg:number|undefined;
    if(r.curve.kind==='ellipse'){
      const sweep=Math.abs(r.curve.ellipse.sweep)*180/Math.PI;
      if(sweep>5&&sweep<180.1){kind='elbow';angleDeg=sweep;}
    }else if(r.curve.kind==='cubic'){
      const c=r.curve.cubic,arc=fitArcToBezier({id:r.id,...c},{maxError:.5});
      if(arc){
        const a=sub(c.p0,arc.center),b=sub(c.p3,arc.center),turn=angle(a,b);
        if(Number.isFinite(turn)&&turn>5&&turn<179.9){kind='elbow';angleDeg=turn;}
      }
    }
    const edge=edges.get(r.id);
    components.push({id:JSON.stringify(['component',r.id]),kind,routeIds:[r.id],nodeIds:edge?[edge.start,edge.end]:[],projectedAngleDeg:angleDeg,angleDeg,attributes:{...attributes[r.id]},graphicalEndWidthsPt:r.graphicalEndWidthsPt});
  }
  for(const n of topology.graph.nodes){
    const ids=[...new Set(n.ports.map(p=>p.routeId))];
    if(ids.length===3){components.push({id:JSON.stringify(['tee',n.id]),kind:'tee',routeIds:ids,nodeIds:[n.id],point:n.point,attributes:{}});continue;}
    if(ids.length!==2)continue;
    const [a,b]=n.ports,r=byId.get(a.routeId),s=byId.get(b.routeId);
    if(!r||!s||r.curve.kind!=='line'||s.curve.kind!=='line')continue;
    const u=sub(pointAt(r.curve,a.end==='start'?1:0),n.point),v=sub(pointAt(s.curve,b.end==='start'?1:0),n.point);
    const turn=180-angle(u,v);
    if(Number.isFinite(turn)&&turn>15&&turn<165){
      components.push({id:JSON.stringify(['bend',n.id]),kind:'elbow',routeIds:ids,nodeIds:[n.id],point:n.point,angleDeg:turn,attributes:{}});
    }
  }
  for(const b of topology.branches){
    const n=topology.graph.nodes.find(n=>n.id===b.branchNodeId);
    if(n)components.push({id:JSON.stringify(['tee',b.id]),kind:'tee',routeIds:[...n.ports.map(p=>p.routeId),b.headerRouteId],nodeIds:[n.id],point:n.point,attributes:{}});
  }
  return components;
}
