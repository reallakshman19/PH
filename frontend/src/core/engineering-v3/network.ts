import type {CurvePiece,RegionProfile,Route} from './contracts';
import {centerlines} from './representation';
import {sourceOfEngineeringRoute} from './rasterAttribution';
import {buildRouteGraph} from './routeGraph';
import {findBranches} from './topology';
import {curveLength,dist,dot,lerp,mergeIntervals,pointAt,sliceSourceIntervals,sub} from './geometry';

export interface StrokeClusterResult {
  thresholdPt:number;
  basis:'connected'|'separated-iso';
  pieces:CurvePiece[];
  clusters:readonly {minPt:number;maxPt:number;count:number;totalLength:number}[];
}

/** A dimension-driven plot can have real symbol/valve gaps at every bend.
 * The alternative evidence is strong pen separation plus at least two
 * substantial isometric axes. It selects ink families, never creates joins. */
function fragmentedIsoPenScore(heavy:readonly CurvePiece[],light:readonly CurvePiece[],contrast:number,profile:RegionProfile):number|undefined {
  if(profile.view!=='isometric'||profile.scale!=='dimension-driven'||contrast<3)return;
  const weighted=heavy.flatMap(piece=>{
    if(piece.curve.kind!=='line')return [];
    const {a,b}=piece.curve.line,length=dist(a,b);
    return length>Math.max(2,profile.tolerancePt*6)?[{angle:Math.atan2(b.y-a.y,b.x-a.x),length}]:[];
  }).sort((a,b)=>b.length-a.length);
  if(weighted.length<3)return;
  // One plotted elbow can contribute many tiny chord pieces. Count each original
  // path once for the population comparison; raw piece count reflects tessellation.
  const plottedLengths=(pieces:readonly CurvePiece[])=>{
    const lengths=new Map<string,number>();
    for(const piece of pieces)lengths.set(piece.pathId,(lengths.get(piece.pathId)??0)+curveLength(piece.curve));
    return [...lengths.values()].sort((a,b)=>a-b);
  };
  const heavyLengths=plottedLengths(heavy),lightLengths=plottedLengths(light);
  if(heavyLengths.length<3||lightLengths.length<heavyLengths.length*2)return;
  if(heavyLengths[Math.floor(heavyLengths.length/2)]<Math.max(3,lightLengths[Math.floor(lightLengths.length/2)]*2))return;
  const unit=Math.PI/3,slop=Math.PI/36;
  const weights=[0,0,0],total=heavyLengths.reduce((sum,value)=>sum+value,0);
  for(const {length,angle} of weighted){
    const turns=(angle-weighted[0].angle)/unit,k=Math.round(turns);
    if(Math.abs(turns-k)*unit<=slop)weights[(k%3+3)%3]+=length;
  }
  const coverage=weights.reduce((sum,value)=>sum+value,0)/total;
  return coverage>=.7&&weights.filter(weight=>weight>=total*.12).length>=2?coverage*Math.log(contrast):undefined;
}

/** Adaptive 1D log-width stroke-family clustering without hardcoded sample-PDF widths.
 * Evaluates natural pen-weight gaps across isometric, plan, and elevation views while
 * requiring both stroke-weight separation and a connected heavy network. */
export function clusterStrokeFamilies(pieces:readonly CurvePiece[],profile:RegionProfile):StrokeClusterResult|undefined{
  if(profile.strokeFocus==='all'||profile.drafting==='include'||profile.representation!=='mixed'||profile.view==='schematic')return undefined;
  const open=pieces.filter(p=>p.paint.includes('stroke')&&!p.closed&&!p.clipped&&!p.dashed&&Number.isFinite(p.strokeWidth)&&p.strokeWidth>0);
  if(open.length<6)return undefined;
  const sortedWidths=[...new Set(open.map(p=>Math.round(p.strokeWidth*1000)/1000))].sort((a,b)=>a-b);
  if(sortedWidths.length<2)return undefined;

  const candidateThresholds:number[]=[];
  for(let i=0;i+1<sortedWidths.length;i++){
    const lo=sortedWidths[i],hi=sortedWidths[i+1];
    if(lo>0&&hi/lo>=1.35)candidateThresholds.push(Math.sqrt(lo*hi));
  }
  if(!candidateThresholds.length)return undefined;

  // Build coarse stroke clusters separated at natural >=1.35x jumps for diagnostics.
  const clusters:{minPt:number;maxPt:number;count:number;totalLength:number}[]=[];
  let start=sortedWidths[0];
  const pushCluster=(minPt:number,maxPt:number)=>{
    const members=open.filter(p=>p.strokeWidth>=minPt-1e-4&&p.strokeWidth<=maxPt+1e-4);
    clusters.push({minPt,maxPt,count:members.length,totalLength:members.reduce((s,p)=>s+curveLength(p.curve),0)});
  };
  for(let i=0;i+1<sortedWidths.length;i++){
    if(sortedWidths[i+1]/sortedWidths[i]>=1.35){
      pushCluster(start,sortedWidths[i]);
      start=sortedWidths[i+1];
    }
  }
  pushCluster(start,sortedWidths[sortedWidths.length-1]);

  let chosen:{thresholdPt:number;pieces:CurvePiece[];connectedRatio:number;score:number}|undefined;
  let fragmented:{thresholdPt:number;pieces:CurvePiece[];score:number}|undefined;
  for(const thresholdPt of candidateThresholds){
    const heavy=open.filter(p=>p.strokeWidth>=thresholdPt),light=open.filter(p=>p.strokeWidth<thresholdPt);
    if(heavy.length<3||light.length<2)continue;
    const minHeavy=heavy.reduce((m,p)=>Math.min(m,p.strokeWidth),Infinity);
    const lightWidths=light.map(p=>p.strokeWidth).sort((a,b)=>a-b);
    const typicalLight=lightWidths[Math.floor((lightWidths.length-1)*.9)];
    if(typicalLight<=0||minHeavy<typicalLight*1.45)continue;

    const splitProfile:RegionProfile={...profile,thickStrokePt:thresholdPt};
    const routes=centerlines(heavy,splitProfile,true),graph=buildRouteGraph(routes,profile.tolerancePt),byId=new Map(routes.map(r=>[r.id,r]));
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
    const connectedRatio=total>0?connectedLength/total:0;
    // Valves, flanges and reducers may interrupt an otherwise coherent plotted network.
    if(maxCount<3||connectedRatio<.55){
      const fallback=fragmentedIsoPenScore(heavy,light,minHeavy/typicalLight,profile);
      if(fallback!==undefined&&(!fragmented||fallback>fragmented.score))fragmented={thresholdPt,pieces:heavy,score:fallback};
      continue;
    }
    const score=connectedRatio*Math.log(minHeavy/typicalLight);
    if(!chosen||(score>chosen.score&&connectedRatio>=chosen.connectedRatio-.05)){
      chosen={thresholdPt,pieces:heavy,connectedRatio,score};
    }
  }
  const selected=chosen??fragmented;
  return selected?{thresholdPt:selected.thresholdPt,pieces:selected.pieces,clusters,basis:chosen?'connected':'separated-iso'}:undefined;
}

/** Select a distinct stroke family for mixed views with a clearly separated, connected
 * pipe-stroke cluster. Thinner paths stay editable in Native CAD. */
export function selectPipeStrokeFamily(pieces:readonly CurvePiece[],profile:RegionProfile){
  const clustered=clusterStrokeFamilies(pieces,profile);
  return clustered?{thresholdPt:clustered.thresholdPt,pieces:clustered.pieces,basis:clustered.basis}:undefined;
}
const eligible=(r:Route)=>r.curve.kind==='line'&&!r.componentHint&&!r.graphicalEndWidthsPt;
const sameStyle=(a:Route,b:Route)=>a.kind===b.kind&&sourceOfEngineeringRoute(a)===sourceOfEngineeringRoute(b)&&a.layer===b.layer&&a.graphicalWidthPt===b.graphicalWidthPt;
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
