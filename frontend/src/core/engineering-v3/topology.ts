import {NearbyPointIndex,geometryTolerance} from '../cad-geometry/pointIndex';
import type {Point2D} from '../cad-geometry/types';
import {DEFAULT_NTS_JOIN_MM,withinNtsLimit,ntsGapMm} from '../pipe-join/ntsJoin';
import {selectMatching} from './matching';
import {pointAt,dist,dot,sub,lerp} from './geometry';
import {buildRouteGraph,type RouteGraph} from './routeGraph';
import type {Route} from './contracts';

export interface RouteAttributes {physicalId?:string;bendRadiusMm?:number;endOutsideDiameterMm?:number;endWallThicknessMm?:number;lineTag?:string;boreMm?:number;outsideDiameterMm?:number;wallThicknessMm?:number;material?:string;rating?:string}
export interface SheetJoin {id:string;from:string;to:string;gapSheetMm:number}
export interface BranchCandidate {id:string;nodeId:string;headerRouteId:string;t:number;point:Point2D;angleDeg:number}
export interface TopologyOptions {tolerancePt?:number;joinSheetMm?:number;autoJoin?:boolean;attributes?:Readonly<Record<string,RouteAttributes>>;branchConnections?:readonly BranchCandidate[]}
const unit=(v:Point2D)=>{const d=Math.hypot(v.x,v.y);return d>1e-9?{x:v.x/d,y:v.y/d}:undefined;};
function outward(route:Route,end:'start'|'end'){
  return end==='start'?unit(sub(pointAt(route.curve,0),pointAt(route.curve,.001))):unit(sub(pointAt(route.curve,1),pointAt(route.curve,.999)));
}
function compatible(a:RouteAttributes|undefined,b:RouteAttributes|undefined){
  return !(a?.lineTag&&b?.lineTag&&a.lineTag.trim().toUpperCase()!==b.lineTag.trim().toUpperCase()
    ||a?.boreMm!==undefined&&b?.boreMm!==undefined&&a.boreMm!==b.boreMm);
}
export function findSheetJoins(graph:RouteGraph,routes:readonly Route[],limitMm=DEFAULT_NTS_JOIN_MM,attributes:Readonly<Record<string,RouteAttributes>>={}):SheetJoin[]{
  if(!Number.isFinite(limitMm)||limitMm<=0)return [];
  const byId=new Map(routes.map(r=>[r.id,r])),ends=graph.nodes.filter(n=>n.ports.length===1);
  const bins=new NearbyPointIndex<typeof ends[number]>(limitMm*72/25.4*(1+16*Number.EPSILON));
  for(const e of ends)bins.insert(e.point,e);
  const pairs:{left:string;right:string;weight:number;join:SheetJoin}[]=[];
  for(const a of ends){
    const ap=a.ports[0],ar=byId.get(ap.routeId);if(!ar)continue;
    const av=outward(ar,ap.end);if(!av)continue;
    for(const b of bins.near(a.point)){
      if(a.id>=b.id||a.layer!==b.layer||a.schematicKind!==b.schematicKind||!withinNtsLimit(a.point,b.point,limitMm))continue;
      const bp=b.ports[0],br=byId.get(bp.routeId);
      if(!br||ar.id===br.id||!compatible(attributes[ar.id],attributes[br.id]))continue;
      const bv=outward(br,bp.end),delta=unit(sub(b.point,a.point));if(!bv||!delta)continue;
      const cos=Math.cos(8*Math.PI/180);
      if(dot(av,delta)<cos||dot(bv,delta)>-cos)continue;
      const gap=ntsGapMm(a.point,b.point);
      pairs.push({left:a.id,right:b.id,weight:1/(1+gap),join:{id:JSON.stringify(['join',a.id,b.id]),from:a.id,to:b.id,gapSheetMm:gap}});
    }
  }
  return selectMatching(pairs).map(p=>p.join);
}
/** A terminal approaching the interior of a header is a tee candidate, never an automatic crossing connection. */
export function findBranches(graph:RouteGraph,routes:readonly Route[],tol=.35):BranchCandidate[]{
  tol=geometryTolerance(tol,.35);
  const result:BranchCandidate[]=[],byId=new Map(routes.map(r=>[r.id,r]));
  const terminals=graph.nodes.filter(n=>n.ports.length===1).sort((a,b)=>a.point.x-b.point.x);
  function lower(x:number){let lo=0,hi=terminals.length;while(lo<hi){const mid=(lo+hi)>>>1;if(terminals[mid].point.x<x)lo=mid+1;else hi=mid;}return lo;}
  for(const header of routes){
    if(header.componentHint||header.curve.kind!=='line')continue;
    const {a,b}=header.curve.line,v=sub(b,a),len=dist(a,b);if(len<=2*tol)continue;
    const right=Math.max(a.x,b.x)+tol,bottom=Math.max(a.y,b.y)+tol,top=Math.min(a.y,b.y)-tol;
    for(let i=lower(Math.min(a.x,b.x)-tol);i<terminals.length&&terminals[i].point.x<=right;i++){
      const node=terminals[i],port=node.ports[0],branch=byId.get(port.routeId);
      if(!branch||branch.componentHint||header.id===branch.id||header.layer!==branch.layer||header.schematicKind!==branch.schematicKind||node.point.y<top||node.point.y>bottom)continue;
      const direction=outward(branch,port.end);if(!direction)continue;
      const t=dot(sub(node.point,a),v)/(len*len);
      if(t*len<=tol||(1-t)*len<=tol)continue;
      const p=lerp(a,b,t);if(dist(p,node.point)>tol)continue;
      const angle=Math.acos(Math.min(1,Math.abs(dot(direction,{x:v.x/len,y:v.y/len}))))*180/Math.PI;
      if(angle<25)continue;
      result.push({id:JSON.stringify(['branch',node.id,header.id]),nodeId:node.id,headerRouteId:header.id,t,point:p,angleDeg:angle});
    }
  }
  return result;
}
export interface BranchConnection {id:string;branchNodeId:string;headerRouteId:string;headerParameter:number}
export interface EngineeringTopology {graph:RouteGraph;joins:SheetJoin[];branchCandidates:BranchCandidate[];branches:BranchConnection[]; unresolvedBranches?:BranchCandidate[]; warnings?:string[]}
export function reconstructTopology(routes:readonly Route[],options:TopologyOptions={}):EngineeringTopology{
  const graph=buildRouteGraph(routes,options.tolerancePt),branchCandidates=findBranches(graph,routes,options.tolerancePt);
  const current=new Map(branchCandidates.map(b=>[b.id,b]));
  const branches:BranchConnection[]=[],unresolvedBranches:BranchCandidate[]=[],seen=new Set<string>();
  for(const saved of options.branchConnections??[]){
    const candidate=current.get(saved.id);
    if(!candidate||candidate.nodeId!==saved.nodeId||candidate.headerRouteId!==saved.headerRouteId){unresolvedBranches.push(saved);continue;}
    if(seen.has(candidate.id))continue;seen.add(candidate.id);
    branches.push({id:candidate.id,branchNodeId:candidate.nodeId,headerRouteId:candidate.headerRouteId,headerParameter:candidate.t});
  }
  const warnings:string[]=[];
  if(unresolvedBranches.length)warnings.push(unresolvedBranches.length+' saved branch connection(s) no longer match current geometry; retained as unresolved.');
  if(graph.unresolvedRouteIds?.length)warnings.push(graph.unresolvedRouteIds.length+' route(s) have unusable endpoints; geometry retained outside the graph.');
  return {graph,branchCandidates,branches,joins:options.autoJoin===false?[]:findSheetJoins(graph,routes,options.joinSheetMm,options.attributes),...(unresolvedBranches.length?{unresolvedBranches}:{}),...(warnings.length?{warnings}:{})};
}
