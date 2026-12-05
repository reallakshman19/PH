import type {Point2D} from '../cad-geometry/types';
import type {Point3D} from '../cad-3d/types';
import {pathSegments} from '../engineering-canvas/curveIntersections';
import type {RegionResult,Route} from './contracts';
import type {DimensionText} from './dimensions';
import type {CoordinateCallout} from './callouts';
import type {RouteGraph} from './routeGraph';
import type {Axis,PartialPoint3,SpatialRoute} from './spatial';
import type {Component} from './components';
import type {MaterialSchedule} from './materialSchedule';
import {materialKind} from './materialSchedule';
import {dist,dot,sub,pointAt} from './geometry';
export interface LengthChain {id:string;routeIds:readonly string[];totalMm:number}
export interface SlopeConstraint {routeId:string;ratio:number;direction:1|-1;lengthBasis:'horizontal'|'centerline'}
export interface LeaderAssociation {labelId:string;nodeId:string;pathId:string}
/** Require a native leader (explicit layer) connecting the text neighborhood to one
 * physical node. A label merely close to a pipe or dimension is not an anchor. */
export function associateLeaders(result:RegionResult,graph:RouteGraph,labels:readonly {id:string;point:Point2D}[],radius=14):LeaderAssociation[]{
 const leaders=result.acquired.paths.filter(p=>/(?:^|[-_ .])leaders?(?:$|[-_ .])/i.test(p.layerName??'')&&!p.content)
  .flatMap(p=>{const seg=pathSegments(p);return seg.length&&seg.every(s=>s.kind==='line')?[{id:p.id,a:pointAt(seg[0],0),b:pointAt(seg[seg.length-1],1)}]:[];});
 const tol=Math.max(.35,result.profile.tolerancePt*2),out:LeaderAssociation[]=[];
 for(const l of labels){
  const matches:LeaderAssociation[]=[];
  for(const leader of leaders)for(const [near,far] of [[leader.a,leader.b],[leader.b,leader.a]]){
   if(dist(l.point,near)>radius)continue;
   for(const n of graph.nodes)if(dist(n.point,far)<=tol)matches.push({labelId:l.id,nodeId:n.id,pathId:leader.id});
  }
  const ids=new Set(matches.map(m=>m.nodeId));if(ids.size===1)out.push(matches[0]);
 }
 return out;
}
export function printedAnchors(callouts:readonly CoordinateCallout[],associations:readonly LeaderAssociation[]){
 const byId=new Map(callouts.map(c=>[c.id,c])),values=new Map<string,Map<Axis,Set<number>>>();
 for(const a of associations){const c=byId.get(a.labelId);if(!c)continue;
  const fields=values.get(a.nodeId)??new Map<Axis,Set<number>>();
  for(const k of ['x','y','z'] as const){const v=c.coordinates[k];if(v===undefined)continue;const set=fields.get(k)??new Set<number>();set.add(v);fields.set(k,set);}
  values.set(a.nodeId,fields);
 }
 const anchors:Record<string,PartialPoint3>={},conflicts:string[]=[];
 for(const [id,fields] of values){const p:PartialPoint3={};for(const [axis,set] of fields){if(set.size===1)p[axis]=[...set][0];else conflicts.push(id+'/'+axis);}anchors[id]=p;}
 return {anchors,conflicts};
}
/** Length sums are explicit written totals across a contiguous, collinear chain.
 * Solve one missing span by subtraction only; never divide an NTS total by pixels. */
export function solveLengthChains(routes:readonly Route[],graph:RouteGraph,base:Readonly<Record<string,number>>,chains:readonly LengthChain[],overrides:Readonly<Record<string,number|undefined>>={}){
 const lengths={...base},notes:string[]=[],byId=new Map(routes.map(r=>[r.id,r])),edges=new Map(graph.edges.map(e=>[e.routeId,e]));
 const validChains=chains.filter(chain=>{
  const members=chain.routeIds.map(id=>byId.get(id)),es=chain.routeIds.map(id=>edges.get(id));
  if(!Number.isFinite(chain.totalMm)||chain.totalMm<=0||new Set(chain.routeIds).size!==chain.routeIds.length||members.length<2||members.some(r=>r?.curve.kind!=='line')||es.some(e=>!e))return false;
  const seed=members[0]!,u=sub(pointAt(seed.curve,1),pointAt(seed.curve,0)),n=Math.hypot(u.x,u.y);
  if(n<=1e-9||members.some(r=>{const v=sub(pointAt(r!.curve,1),pointAt(r!.curve,0)),len=Math.hypot(v.x,v.y);return !len||Math.abs(dot(u,v)/(n*len))<.999;}))return false;
  const degree=new Map<string,number>(),adj=new Map<string,string[]>();
  for(const e of es){for(const [a,b] of [[e!.start,e!.end],[e!.end,e!.start]]){degree.set(a,(degree.get(a)??0)+1);const list=adj.get(a)??[];list.push(b);adj.set(a,list);}}
  if([...degree.values()].some(v=>v>2)||[...degree.values()].filter(v=>v===1).length!==2)return false;
  const first=[...degree.keys()][0],seen=new Set([first]),queue=[first];for(let i=0;i<queue.length;i++)for(const id of adj.get(queue[i])??[])if(!seen.has(id)){seen.add(id);queue.push(id);}
  return seen.size===degree.size;
 });
 for(let pass=0;pass<=validChains.length;pass++){
  const candidates=new Map<string,Set<number>>();
  for(const c of validChains){
   const missing=c.routeIds.filter(id=>lengths[id]===undefined),sum=c.routeIds.reduce((s,id)=>s+(lengths[id]??0),0);
   if(missing.length===1&&!Object.hasOwn(overrides,missing[0])&&c.totalMm-sum>0){const set=candidates.get(missing[0])??new Set<number>();set.add(c.totalMm-sum);candidates.set(missing[0],set);}
  }
  let changed=false;
  for(const [id,set] of candidates)if(set.size===1){lengths[id]=[...set][0];changed=true;}
  if(!changed)break;
 }
 for(const c of chains){if(!validChains.includes(c)){notes.push(c.id+': not a contiguous straight chain');continue;}const missing=c.routeIds.filter(id=>lengths[id]===undefined);if(missing.length)notes.push(c.id+': '+missing.length+' unknown spans');else if(Math.abs(c.totalMm-c.routeIds.reduce((s,id)=>s+lengths[id],0))>.01)notes.push(c.id+': written chain total differs from known spans');}
 return {lengths,notes};
}
export function slopeDelta(route:SpatialRoute,written:number|undefined,constraint:SlopeConstraint):PartialPoint3|undefined{
 const axis=route.axisCandidate,sign=route.directionSign;
 if(!axis||axis==='z'||!sign||!written||written<=0||!Number.isFinite(constraint.ratio)||constraint.ratio<0||![1,-1].includes(constraint.direction))return;
 const horizontal=constraint.lengthBasis==='horizontal'?written:written/Math.hypot(1,constraint.ratio);
 return {x:0,y:0,z:constraint.direction*horizontal*constraint.ratio,[axis]:sign*horizontal};
}
const unit3=(p:Point3D):Point3D|undefined=>{const n=Math.hypot(p.x,p.y,p.z);return n>1e-9?{x:p.x/n,y:p.y/n,z:p.z/n}:undefined;};
const complete=(p:PartialPoint3|undefined):p is Point3D=>!!p&&[p.x,p.y,p.z].every(v=>typeof v==='number'&&Number.isFinite(v));
const minus=(a:Point3D,b:Point3D):Point3D=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const dot3=(a:Point3D,b:Point3D)=>a.x*b.x+a.y*b.y+a.z*b.z;
/** Derive physical elbow geometry from solved tangent endpoints and exactly one
 * adjacent physical straight run at each port. The projected sweep is not used. */
export function physicalElbow(component:Component,graph:RouteGraph,routes:readonly Route[],coordinates:Readonly<Record<string,PartialPoint3>>){
 if(component.kind!=='elbow'||component.routeIds.length!==1)return;
 const id=component.routeIds[0],edge=graph.edges.find(e=>e.routeId===id),a=edge?coordinates[edge.start]:undefined,b=edge?coordinates[edge.end]:undefined;
 if(!edge||!complete(a)||!complete(b))return;
 const tangent=(nodeId:string,incoming:boolean)=>{
  const ports=graph.nodes.find(n=>n.id===nodeId)?.ports.filter(p=>p.routeId!==id)??[];
  if(ports.length!==1||routes.find(r=>r.id===ports[0].routeId)?.curve.kind!=='line')return;
  const e=graph.edges.find(e=>e.routeId===ports[0].routeId);if(!e)return;
  const here=coordinates[nodeId],other=coordinates[e.start===nodeId?e.end:e.start];
  if(!complete(here)||!complete(other))return;
  return unit3(incoming?minus(here,other):minus(other,here));
 };
 const u=tangent(edge.start,true),v=tangent(edge.end,false);if(!u||!v)return;
 const theta=Math.acos(Math.max(-1,Math.min(1,dot3(u,v))));
 if(theta<.001||theta>Math.PI-.001)return;
 const d=minus(b,a),sum={x:u.x+v.x,y:u.y+v.y,z:u.z+v.z},factor=dot3(d,sum)/dot3(sum,sum);
 if(factor<=0||Math.hypot(d.x-factor*sum.x,d.y-factor*sum.y,d.z-factor*sum.z)>Math.max(.01,Math.hypot(d.x,d.y,d.z)*.0001))return;
 const radius=factor/Math.tan(theta/2);
 return {radiusMm:radius,angleRad:theta,tangentIn:u,tangentOut:v,start:a,end:b};
}
/** Link only an explicitly numbered item label whose native leader terminates at a
 * unique component of the matching type. A material row by itself creates no part. */
export function autoMaterialLinks(result:RegionResult,graph:RouteGraph,components:readonly Component[],schedules:readonly MaterialSchedule[],texts:readonly DimensionText[],manual:Readonly<Record<string,string>>={}){
 const rows=schedules.flatMap(s=>s.rows),labels=texts.flatMap(t=>{const m=t.text.trim().match(/^(?:ITEM|PT\.?\s*NO\.?|PART\s*NO\.?)\s*[:#]?\s*(\d+[A-Z]?)$/i);return m?[{id:t.id,point:t.center,item:m[1]}]:[];});
 const assoc=associateLeaders(result,graph,labels),byLabel=new Map(labels.map(l=>[l.id,l])),candidates=new Map<string,Set<string>>();
 for(const a of assoc){const label=byLabel.get(a.labelId),matched=rows.filter(r=>r.item===label?.item);if(matched.length!==1)continue;
  const row=matched[0],cs=components.filter(c=>c.nodeIds.includes(a.nodeId)&&c.kind===materialKind(row.description));if(cs.length!==1)continue;
  const set=candidates.get(cs[0].id)??new Set<string>();set.add(row.id);candidates.set(cs[0].id,set);
 }
 return {...Object.fromEntries([...candidates].filter(([,s])=>s.size===1).map(([id,s])=>[id,[...s][0]])),...manual};
}

/** Explicit physical radius plus the two known adjacent signed physical directions
 * yields a bend displacement even before absolute plant coordinates are solved. */
export function elbowDisplacement(component:Component,graph:RouteGraph,spatial:readonly SpatialRoute[],routes:readonly Route[]){
 const radius=component.attributes.bendRadiusMm;
 if(component.kind!=='elbow'||component.routeIds.length!==1||radius===undefined||!Number.isFinite(radius)||radius<=0)return;
 const id=component.routeIds[0],edge=graph.edges.find(e=>e.routeId===id);if(!edge)return;
 const byId=new Map(spatial.map(r=>[r.routeId,r]));
 function tangent(nodeId:string,incoming:boolean){
  const ports=graph.nodes.find(n=>n.id===nodeId)?.ports.filter(p=>p.routeId!==id)??[];
  if(ports.length!==1||routes.find(r=>r.id===ports[0].routeId)?.curve.kind!=='line')return;
  const p=ports[0],route=byId.get(p.routeId);if(!route)return;
  const sign=(p.end==='start'?1:-1)*(incoming?-1:1);
  if(complete(route.deltaMm)){const d=route.deltaMm;return unit3({x:d.x*sign,y:d.y*sign,z:d.z*sign});}
  // Without a physical delta, an explicit ISO axis orientation can determine
  // direction but not length. Slopes need a solved physical delta.
  if(route.axisCandidate&&route.directionSign){const v:Point3D={x:0,y:0,z:0};v[route.axisCandidate]=sign*route.directionSign;return v;}
 }
 const u=tangent(edge.start,true),v=tangent(edge.end,false);if(!u||!v)return;
 const angle=Math.acos(Math.max(-1,Math.min(1,dot3(u,v))));
 if(angle<.001||angle>Math.PI-.001)return;
 const k=radius*Math.tan(angle/2);
 return {x:k*(u.x+v.x),y:k*(u.y+v.y),z:k*(u.z+v.z)};
}
