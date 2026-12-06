import {NearbyPointIndex,finitePoint,geometryTolerance} from '../cad-geometry/pointIndex';
import {sourceDotEndpointRadius} from './contracts';
import type {Point2D} from '../cad-geometry/types';
import type {Route,SchematicJunctionWitness} from './contracts';
import type {Axis,PartialPoint3,SpatialRoute} from './spatial';
import {pointAt,dist,sub} from './geometry';
export interface RouteNode {id:string;point:Point2D;layer?:string;schematicKind?:Route['schematicKind'];ports:{routeId:string;end:'start'|'end'}[]}
export interface RouteEdge {routeId:string;start:string;end:string}
export interface RouteGraph {nodes:RouteNode[];edges:RouteEdge[]; unresolvedRouteIds?:string[]}
/** Archive/runtime input is untrusted. A moved or reshaped route may no
 * longer support its saved source witness; in that case preserve a free end. */
function currentWitness(value:unknown,point:Point2D,route:Route,tol:number):SchematicJunctionWitness|undefined {
  if(!value||typeof value!=='object'||route.schematicKind!=='process'||route.curve.kind!=='line')return;
  const w=value as Partial<SchematicJunctionWitness>;
  if(typeof w.sourcePathId!=='string'||!w.sourcePathId||!w.point||!Number.isFinite(w.point.x)||!Number.isFinite(w.point.y)||
    typeof w.radius!=='number'||!Number.isFinite(w.radius)||w.radius<.55||w.radius>4||dist(point,w.point)>sourceDotEndpointRadius(w.radius)+1e-8)return;
  const {a,b}=route.curve.line,d=sub(b,a),offset=sub(w.point,a),len=dist(a,b);
  if(len<=1e-8||Math.abs(d.x*offset.y-d.y*offset.x)/len>Math.min(w.radius*.35,Math.min(.5,Math.max(.08,tol))))return;
  return w as SchematicJunctionWitness;
}
/** Endpoint graph; interior intersections are not physical connections by default. */
export function buildRouteGraph(routes:readonly Route[],tolerancePt=.35):RouteGraph{
  const nodes:RouteNode[]=[],edges:RouteEdge[]=[];
  const witnessed=new Map<string,RouteNode>();
  const tol=geometryTolerance(tolerancePt,.35),bins=new NearbyPointIndex<RouteNode>(tol);
  function node(point:Point2D,route:Route,end:'start'|'end'):string{
    // A source dot is the only authority for an inferred route's connectivity.
    // Its unwitnessed end must not enter the ordinary tolerance bins.
    if(route.schematicJunctions!==undefined){
      const ends=route.schematicJunctions;
      const evidence=Array.isArray(ends)&&ends.length===2?currentWitness(ends[end==='start'?0:1],point,route,tol):undefined;
      const id=evidence?JSON.stringify(['source-dot',route.schematicKind,evidence.sourcePathId]):JSON.stringify([route.id,end]);
      let q=witnessed.get(id);
      if(!q){
        q={id,point:evidence?.point??point,layer:route.layer,schematicKind:route.schematicKind,ports:[]};
        nodes.push(q);witnessed.set(id,q);
      }
      q.ports.push({routeId:route.id,end});return id;
    }
    const near=bins.near(point).filter(q=>q.layer===route.layer&&q.schematicKind===route.schematicKind);
    near.sort((a,b)=>dist(a.point,point)-dist(b.point,point)||a.id.localeCompare(b.id));
    let q=near[0];
    if(!q){
      q={id:JSON.stringify([route.id,end]),point,layer:route.layer,schematicKind:route.schematicKind,ports:[]};nodes.push(q);
      bins.insert(point,q);
    }
    q.ports.push({routeId:route.id,end});return q.id;
  }
  const unresolvedRouteIds:string[]=[];
  for(const r of [...routes].sort((a,b)=>a.id.localeCompare(b.id))){
    const a=pointAt(r.curve,0),b=pointAt(r.curve,1);
    if(!finitePoint(a)||!finitePoint(b)){unresolvedRouteIds.push(r.id);continue;}
    edges.push({routeId:r.id,start:node(a,r,'start'),end:node(b,r,'end')});
  }
  return {nodes,edges,...(unresolvedRouteIds.length?{unresolvedRouteIds}:{})};
}
export interface CoordinateConflict {nodeId:string;axis:Axis;existing:number;proposed:number;routeId:string}
/** Propagate known signed axis deltas from supplied physical anchors.
 * Unknown values remain unknown; inconsistent loops are reported without preventing partial output.
 */
export function propagateCoordinates(graph:RouteGraph,spatial:readonly SpatialRoute[],anchors:Readonly<Record<string,PartialPoint3>>={},toleranceMm=.01){
  const coordinates:Record<string,PartialPoint3>=Object.fromEntries(graph.nodes.map(n=>[n.id,{...anchors[n.id]}]));
  const conflicts:CoordinateConflict[]=[],seen=new Set<string>();
  const byRoute=new Map(spatial.map(r=>[r.routeId,r]));
  const adjacency=new Map<string,{to:string;delta:PartialPoint3;routeId:string}[]>();
  for(const edge of graph.edges){
    const r=byRoute.get(edge.routeId);
    if(!r?.deltaMm)continue;
    for(const [from,to,sign] of [[edge.start,edge.end,1],[edge.end,edge.start,-1]] as const){
      const delta:PartialPoint3={};
      for(const axis of ['x','y','z'] as const){const n=r.deltaMm[axis];if(n!==undefined&&Number.isFinite(n))delta[axis]=sign*n;}
      const list=adjacency.get(from)??[];list.push({to,delta,routeId:edge.routeId});adjacency.set(from,list);
    }
  }
  const queue=graph.nodes.filter(n=>Object.values(coordinates[n.id]).some(Number.isFinite)).map(n=>n.id);
  for(let i=0;i<queue.length;i++){
    const from=queue[i],a=coordinates[from];
    for(const e of adjacency.get(from)??[]){
      const b=coordinates[e.to];let changed=false;
      for(const axis of ['x','y','z'] as const){
        const v=a[axis],d=e.delta[axis];if(v===undefined||d===undefined||!Number.isFinite(v))continue;
        const proposed=v+d,existing=b[axis];
        if(existing===undefined){b[axis]=proposed;changed=true;}
        else if(Math.abs(existing-proposed)>toleranceMm){
          const k=JSON.stringify([e.to,axis,e.routeId]);if(!seen.has(k)){seen.add(k);conflicts.push({nodeId:e.to,axis,existing,proposed,routeId:e.routeId});}
        }
      }
      if(changed)queue.push(e.to);
    }
  }
  return {coordinates,conflicts};
}
