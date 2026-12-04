import type {CurvePiece,RegionProfile,Route} from './contracts';
import {centerlines} from './representation';
import {buildRouteGraph} from './routeGraph';
import {findBranches} from './topology';
import {curveLength,dist,dot,lerp,mergeIntervals,pointAt,sliceSourceIntervals,sub} from './geometry';

/** Select a distinct stroke family only for a thick-line interpretation or a mixed
 * isometric with a clearly separated, connected heavy-stroke network. No graphical
 * measurement becomes a physical pipe diameter. The caller retains all source paths. */
export function selectPipeStrokeFamily(pieces:readonly CurvePiece[],profile:RegionProfile){
  if(profile.strokeFocus==='all'||profile.drafting==='include'||profile.representation!=='mixed'||profile.view!=='isometric')return undefined;
  const open=pieces.filter(p=>p.paint.includes('stroke')&&!p.closed&&!p.clipped&&!p.dashed&&Number.isFinite(p.strokeWidth)&&p.strokeWidth>0);
  const heavy=open.filter(p=>p.strokeWidth>=profile.thickStrokePt),light=open.filter(p=>p.strokeWidth<profile.thickStrokePt);
  if(heavy.length<3||light.length<heavy.length*2)return undefined;
  const minHeavy=heavy.reduce((m,p)=>Math.min(m,p.strokeWidth),Infinity),lightWidths=light.map(p=>p.strokeWidth).sort((a,b)=>a-b);
  const typicalLight=lightWidths[Math.floor((lightWidths.length-1)*.95)];
  if(minHeavy<typicalLight*2.5)return undefined;
  const routes=centerlines(heavy,profile,true),graph=buildRouteGraph(routes,profile.tolerancePt),byId=new Map(routes.map(r=>[r.id,r]));
  const neighbors=new Map<string,string[]>();
  for(const e of graph.edges)for(const n of [e.start,e.end]){const a=neighbors.get(n)??[];a.push(e.routeId);neighbors.set(n,a);}
  const routeNodes=new Map(graph.edges.map(e=>[e.routeId,[e.start,e.end]])),seen=new Set<string>();
  let connectedLength=0,maxCount=0,total=0;
  for(const route of routes){
    const length=curveLength(route.curve);total+=length;if(seen.has(route.id))continue;
    const queue=[route.id];seen.add(route.id);let size=0;
    for(let i=0;i<queue.length;i++){
      const id=queue[i];size+=curveLength(byId.get(id)!.curve);
      for(const n of routeNodes.get(id)??[])for(const next of neighbors.get(n)??[])if(!seen.has(next)){seen.add(next);queue.push(next);}
    }
    if(queue.length>=2)connectedLength+=size;
    maxCount=Math.max(maxCount,queue.length);
  }
  // Valves, flanges and reducers may interrupt an otherwise coherent plotted network.
  if(maxCount<3||connectedLength<total*.6)return undefined;
  return {thresholdPt:profile.thickStrokePt,pieces:heavy};
}
const eligible=(r:Route)=>r.curve.kind==='line'&&!r.componentHint&&!r.graphicalEndWidthsPt;
const sameStyle=(a:Route,b:Route)=>a.kind===b.kind&&a.layer===b.layer&&a.graphicalWidthPt===b.graphicalWidthPt;
/** Merge uninterrupted straight routes, but never merge through a branch or a curved
 * fitting. Source IDs remain the authority; geometrical widths remain graphical. */
export function consolidateStraightRoutes(routes:readonly Route[],tol:number):Route[]{
  const graph=buildRouteGraph(routes,tol),byId=new Map(routes.map(r=>[r.id,r])),links=new Map<string,Set<string>>();
  for(const node of graph.nodes){
    if(node.ports.length!==2)continue;
    const [p,q]=node.ports,a=byId.get(p.routeId),b=byId.get(q.routeId);
    if(!a||!b||a===b||!eligible(a)||!eligible(b)||!sameStyle(a,b))continue;
    const u=sub(pointAt(a.curve,p.end==='start'?1:0),node.point),v=sub(pointAt(b.curve,q.end==='start'?1:0),node.point);
    const nu=Math.hypot(u.x,u.y),nv=Math.hypot(v.x,v.y);
    if(nu<=tol||nv<=tol||dot(u,v)/(nu*nv)>-Math.cos(.5*Math.PI/180))continue;
    for(const [x,y] of [[a.id,b.id],[b.id,a.id]]){const list=links.get(x)??new Set<string>();list.add(y);links.set(x,list);}
  }
  const seen=new Set<string>(),out:Route[]=[];
  for(const route of routes){
    if(seen.has(route.id))continue;
    const queue=[route.id];seen.add(route.id);
    for(let i=0;i<queue.length;i++)for(const next of links.get(queue[i])??[])if(!seen.has(next)){seen.add(next);queue.push(next);}
    if(queue.length===1||route.curve.kind!=='line'){out.push(route);continue;}
    const members=queue.map(id=>byId.get(id)!),a=route.curve.line.a,b=route.curve.line.b,len=dist(a,b),u={x:(b.x-a.x)/len,y:(b.y-a.y)/len};
    let lo=0,hi=len,maxDeviation=0;
    for(const r of members)for(const t of [0,1]){
      const d=sub(pointAt(r.curve,t),a),s=dot(d,u);lo=Math.min(lo,s);hi=Math.max(hi,s);maxDeviation=Math.max(maxDeviation,Math.abs(d.x*u.y-d.y*u.x));
    }
    if(maxDeviation>tol){out.push(...members);continue;}
    const ids=[...new Set(members.flatMap(r=>r.sourceIds))].sort(),at=(t:number)=>({x:a.x+t*u.x,y:a.y+t*u.y});
    const orderedMembers=[...members].sort((x,y)=>{
      const px=Math.min(dot(sub(pointAt(x.curve,0),a),u),dot(sub(pointAt(x.curve,1),a),u));
      const py=Math.min(dot(sub(pointAt(y.curve,0),a),u),dot(sub(pointAt(y.curve,1),a),u));
      return px-py;
    });
    const sourceIntervals=mergeIntervals(orderedMembers.flatMap(r=>r.sourceIntervals??[]));
    out.push({...route,id:JSON.stringify([route.kind,...ids]),sourceIds:ids,...(sourceIntervals.length?{sourceIntervals}:{}),curve:{kind:'line',line:{a:at(lo),b:at(hi)}}});
  }
  return out;
}
/** Connect a terminal meeting exactly one header. Interior/interior crossings are
 * not tees. Multiple competing headers remain separately editable. */
export function splitUniqueBranches(routes:readonly Route[],tol:number):Route[]{
  const graph=buildRouteGraph(routes,tol),candidates=findBranches(graph,routes,tol),byNode=new Map<string,typeof candidates>();
  for(const c of candidates){const a=byNode.get(c.nodeId)??[];a.push(c);byNode.set(c.nodeId,a);}
  const splits=new Map<string,number[]>(),byRoute=new Map(routes.map(r=>[r.id,r]));
  for(const list of byNode.values()){
    if(list.length!==1)continue;
    const c=list[0],r=byRoute.get(c.headerRouteId);
    if(!r||!eligible(r))continue;
    const a=splits.get(r.id)??[];a.push(c.t);splits.set(r.id,a);
  }
  return routes.flatMap(r=>{
    const ts=splits.get(r.id);
    if(!ts||r.curve.kind!=='line')return [r];
    const {a,b}=r.curve.line,len=dist(a,b),unique=[0];
    for(const t of ts.sort((a,b)=>a-b))if((t-unique[unique.length-1])*len>tol&&(1-t)*len>tol)unique.push(t);
    unique.push(1);if(unique.length===2)return [r];
    return unique.slice(1).map((t,i)=>{
      const sliced=sliceSourceIntervals(r.sourceIntervals,unique[i],t);
      return {...r,...(sliced?.length?{sourceIntervals:sliced}:{}),id:JSON.stringify(['network-span',r.id,i]),curve:{kind:'line' as const,line:{a:lerp(a,b,unique[i]),b:lerp(a,b,t)}}};
    });
  });
}
