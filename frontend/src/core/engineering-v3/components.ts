import type {SymbolPortDefinition} from '../engineering-workspace/sourceRegions';
import {fitArcToBezier} from '../cad-geometry/arcFitting';
import type {Point2D} from '../cad-geometry/types';
import type {Route} from './contracts';
import type {EngineeringTopology,RouteAttributes} from './topology';
import {pointAt,dist,dot,sub} from './geometry';

export type ComponentKind='pipe'|'elbow'|'tee'|'reducer'|'flange'|'valve'|'support'|'unknown';
export interface Component {id:string;kind:ComponentKind;routeIds:readonly string[];nodeIds:readonly string[];point?:Point2D;angleDeg?:number;projectedAngleDeg?:number;attributes:RouteAttributes;graphicalEndWidthsPt?:readonly [number,number];matchedTemplateId?:string;portMap?:readonly {nodeId?:string;templatePortId:string}[]}
export interface SymbolTemplate {
  id:string;kind:ComponentKind;ports:number;segments:readonly {a:Point2D;b:Point2D}[];
  portDefs?:readonly SymbolPortDefinition[];
  allowRotation?:boolean;allowReflection?:boolean;allowUniformScale?:boolean;version?:number;
}
export interface SymbolShape {id:string;ports:number;segments:readonly {a:Point2D;b:Point2D}[];portPoints?:readonly Point2D[]}
export interface SymbolMatch {
  templateId:string;kind:ComponentKind;error:number;reflected?:boolean;rotationRad?:number;
  portMap?:readonly {shapePortIndex:number;templatePortId:string}[];
}
const angle=(a:Point2D,b:Point2D)=>Math.acos(Math.max(-1,Math.min(1,dot(a,b)/(Math.hypot(a.x,a.y)*Math.hypot(b.x,b.y)))))*180/Math.PI;
function signature(s:Pick<SymbolShape,'segments'>):{dists:number[];span:number}{
  const points=s.segments.flatMap(e=>[e.a,e.b]),lengths:number[]=[];
  for(let i=0;i<points.length;i++)for(let j=i+1;j<points.length;j++)lengths.push(dist(points[i],points[j]));
  const max=Math.max(0,...lengths);return {dists:max?lengths.sort((a,b)=>a-b).map(v=>v/max):[],span:max};
}
function normalizeFrame(pts:readonly Point2D[]){
  const cx=pts.reduce((s,p)=>s+p.x,0)/Math.max(1,pts.length);
  const cy=pts.reduce((s,p)=>s+p.y,0)/Math.max(1,pts.length);
  const centered=pts.map(p=>({x:p.x-cx,y:p.y-cy}));
  const scale=Math.max(1e-8,...centered.map(p=>Math.hypot(p.x,p.y)));
  return centered.map(p=>({x:p.x/scale,y:p.y/scale}));
}
function matchPorts(shapePts:readonly Point2D[],templatePorts:readonly SymbolPortDefinition[],allowRotation:boolean,allowReflection:boolean){
  if(shapePts.length!==templatePorts.length||!shapePts.length)return {matched:true,reflected:false,rotationRad:0,portMap:undefined};
  const normShape=normalizeFrame(shapePts);
  const normTpl=normalizeFrame(templatePorts);
  const sAngle=(p:Point2D)=>Math.atan2(p.y,p.x);
  let best:{error:number;reflected:boolean;rotationRad:number;portMap:{shapePortIndex:number;templatePortId:string}[]}|undefined;
  const reflections=allowReflection?[false,true]:[false];
  for(const reflect of reflections){
    const tplPts=normTpl.map(p=>reflect?{x:p.x,y:-p.y}:p);
    const rotations=allowRotation?tplPts.map((tp,ti)=>sAngle(normShape[0])-sAngle(tp)+(ti*0)):[0];
    for(const theta of rotations){
      const c=Math.cos(theta),s=Math.sin(theta);
      const rotTpl=tplPts.map(p=>({x:p.x*c-p.y*s,y:p.x*s+p.y*c}));
      const used=new Set<number>();
      let err=0;
      const map:{shapePortIndex:number;templatePortId:string}[]=[];
      for(let si=0;si<normShape.length;si++){
        let bestIdx=-1,bestDist=Infinity;
        for(let ti=0;ti<rotTpl.length;ti++){
          if(used.has(ti))continue;
          const d=dist(normShape[si],rotTpl[ti]);
          if(d<bestDist){bestDist=d;bestIdx=ti;}
        }
        if(bestIdx<0)break;
        used.add(bestIdx);
        err+=bestDist*bestDist;
        map.push({shapePortIndex:si,templatePortId:templatePorts[bestIdx].id});
      }
      if(map.length===normShape.length){
        const rms=Math.sqrt(err/normShape.length);
        if(!best||rms<best.error)best={error:rms,reflected:reflect,rotationRad:theta,portMap:map};
      }
    }
  }
  return best&&best.error<=0.45?{matched:true as const,...best}:{matched:false as const,error:1,reflected:false,rotationRad:0,portMap:undefined};
}
export function matchSymbols(shape:SymbolShape,templates:readonly SymbolTemplate[]):SymbolMatch[]{
  const a=signature(shape);
  return templates.filter(t=>t.ports===shape.ports&&t.segments.length===shape.segments.length).flatMap(t=>{
    const b=signature(t);if(!a.dists.length||a.dists.length!==b.dists.length)return [];
    if(t.allowUniformScale===false&&Math.abs(a.span-b.span)>Math.max(0.5,b.span*0.1))return [];
    const error=Math.sqrt(a.dists.reduce((sum,v,i)=>sum+(v-b.dists[i])**2,0)/a.dists.length);
    if(t.portDefs?.length&&shape.portPoints?.length){
      const align=matchPorts(shape.portPoints,t.portDefs,t.allowRotation!==false,t.allowReflection===true);
      if(!align.matched)return [];
      return [{templateId:t.id,kind:t.kind,error:(error+(align.error??0))/2,reflected:align.reflected,rotationRad:align.rotationRad,portMap:align.portMap}];
    }
    const portMap=t.portDefs?.map((p,i)=>({shapePortIndex:i,templatePortId:p.id}));
    return [{templateId:t.id,kind:t.kind,error,...(portMap?.length?{portMap}:{})}];
  }).sort((a,b)=>a.error-b.error||a.templateId.localeCompare(b.templateId));
}
export function recognizeComponents(
  routes:readonly Route[],
  topology:EngineeringTopology,
  attributes:Readonly<Record<string,RouteAttributes>>={},
  templates:readonly SymbolTemplate[]=[],
):Component[]{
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
    let matchedTemplateId:string|undefined;
    let portMap:readonly {nodeId?:string;templatePortId:string}[]|undefined;
    const edge=edges.get(r.id);
    if(templates.length&&r.curve.kind==='line'){
      const matches=matchSymbols({id:r.id,ports:edge?2:0,segments:[{a:r.curve.line.a,b:r.curve.line.b}],portPoints:edge?[r.curve.line.a,r.curve.line.b]:undefined},templates);
      const best=matches[0];
      if(best&&best.error<=0.25){
        kind=best.kind;
        matchedTemplateId=best.templateId;
        if(best.portMap?.length){
          const nodeIds=[edge?.start,edge?.end];
          portMap=best.portMap.map(m=>({...(nodeIds[m.shapePortIndex]?{nodeId:nodeIds[m.shapePortIndex]}:{}),templatePortId:m.templatePortId}));
        }
      }
    }
    components.push({
      id:JSON.stringify(['component',r.id]),kind,routeIds:[r.id],nodeIds:edge?[edge.start,edge.end]:[],
      projectedAngleDeg:angleDeg,angleDeg,attributes:{...attributes[r.id]},graphicalEndWidthsPt:r.graphicalEndWidthsPt,
      ...(matchedTemplateId?{matchedTemplateId}:{}),...(portMap?{portMap}:{}),
    });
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
