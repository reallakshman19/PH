import type {Axis,PartialPoint3} from './spatial';
import type {EngineeringModel} from './engineering';
import {solveCoordinates,type DeltaConstraint,type PositionConstraint} from './solver';

export interface ViewInstance {id:string;model:EngineeringModel;/** Shared engineering frame, not a local sheet origin. */frameId?:string}
export interface NodeRef {viewId:string;nodeId:string}
export interface ViewLink {id:string;a:NodeRef;b:NodeRef}
export interface RouteRef {viewId:string;routeId:string}
export interface RouteLinkSuggestion {a:RouteRef;b:RouteRef;lineTag:string;lengthDifferenceMm?:number}
const key=(r:NodeRef)=>JSON.stringify([r.viewId,r.nodeId]);
const tag=(s:string|undefined)=>s?.trim().toUpperCase()??'';
/** Unique line tags can suggest a route correspondence, not endpoint orientation. */
export function suggestRouteLinks(views:readonly ViewInstance[]):RouteLinkSuggestion[]{
  const groups=views.map(v=>{
    const map=new Map<string,RouteRef[]>();
    for(const c of v.model.components){
      const t=tag(c.attributes.lineTag);
      if(!t||c.routeIds.length!==1||c.kind!=='pipe')continue;
      const list=map.get(t)??[];list.push({viewId:v.id,routeId:c.routeIds[0]});map.set(t,list);
    }
    return map;
  });
  const out:RouteLinkSuggestion[]=[];
  for(let i=0;i<views.length;i++)for(let j=i+1;j<views.length;j++){
    for(const [lineTag,a] of groups[i]){
      const b=groups[j].get(lineTag);if(a.length!==1||b?.length!==1)continue;
      const l1=views[i].model.spatial.routes.find(r=>r.routeId===a[0].routeId)?.lengthMm;
      const l2=views[j].model.spatial.routes.find(r=>r.routeId===b[0].routeId)?.lengthMm;
      out.push({a:a[0],b:b[0],lineTag,lengthDifferenceMm:l1!==undefined&&l2!==undefined?Math.abs(l1-l2):undefined});
    }
  }
  return out;
}
/** Merge corresponding nodes by explicit links; local sheet origins are not plant coordinates.
 * Only position observations in the selected shared frame are used. Direction deltas remain
 * usable across linked views when the respective spatial options establish the model axes.
 */
export function fuseViews(views:readonly ViewInstance[],links:readonly ViewLink[],frameId?:string,fixed:Readonly<Record<string,PartialPoint3>>={}){
  const parent=new Map<string,string>(),members:NodeRef[]=[];
  for(const v of views)for(const n of v.model.topology.graph.nodes){const ref={viewId:v.id,nodeId:n.id};members.push(ref);parent.set(key(ref),key(ref));}
  const root=(x:string):string=>{
    let p=parent.get(x)??x;
    while(p!==(parent.get(p)??p))p=parent.get(p)!;
    let q=x;while(parent.has(q)&&parent.get(q)!==q){const next=parent.get(q)!;parent.set(q,p);q=next;}
    return p;
  };
  for(const l of links){
    const a=key(l.a),b=key(l.b);if(!parent.has(a)||!parent.has(b))continue;
    const x=root(a),y=root(b);if(x!==y)parent.set(x<y?y:x,x<y?x:y);
  }
  const nodeIds=[...new Set(members.map(n=>root(key(n))))],deltas:DeltaConstraint[]=[],positions:PositionConstraint[]=[];
  for(const view of views){
    const routes=new Map(view.model.spatial.routes.map(r=>[r.routeId,r]));
    for(const e of view.model.topology.graph.edges){
      const s=routes.get(e.routeId);if(!s)continue;
      const from=root(key({viewId:view.id,nodeId:e.start})),to=root(key({viewId:view.id,nodeId:e.end}));
      const id=JSON.stringify([view.id,e.routeId]);
      const delta:PartialPoint3={...s.deltaMm};
      for(const axis of ['x','y','z'] as const){
        const a=s.start[axis],b=s.end[axis];if(a!==undefined&&b!==undefined&&Number.isFinite(a)&&Number.isFinite(b))delta[axis]=b-a;
      }
      if(Object.keys(delta).length)deltas.push({id,from,to,deltaMm:delta});
      if(frameId!==undefined&&view.frameId===frameId){
        positions.push({id:id+'/start',nodeId:from,position:s.start},{id:id+'/end',nodeId:to,position:s.end});
      }
    }
  }
  const fixedRoot:Record<string,PartialPoint3>={},anchorConflicts:{nodeId:string;axis:Axis;values:number[]}[]=[];
  for(const [id,p] of Object.entries(fixed)){
    if(!parent.has(id))continue;
    const r=root(id),value=fixedRoot[r]??{};
    for(const axis of ['x','y','z'] as const){
      const n=p[axis];if(n===undefined||!Number.isFinite(n))continue;
      if(value[axis]!==undefined&&value[axis]!==n)anchorConflicts.push({nodeId:r,axis,values:[value[axis]!,n]});
      else value[axis]=n;
    }
    fixedRoot[r]=value;
  }
  const solved=solveCoordinates({nodeIds,fixed:fixedRoot,deltas,positions});
  return {nodeGroups:Object.fromEntries(members.map(n=>[key(n),root(key(n))])),solved,anchorConflicts};
}
export const viewNodeKey=key;
