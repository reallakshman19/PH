import {sourceDotEndpointRadius} from './contracts';
import type {CadHarvestedPath,Point2D} from '../cad-geometry/types';
import {pathSegments,segmentEnvelope} from '../engineering-canvas/curveIntersections';
import {pathGeometryBounds} from '../engineering-canvas/pathBounds';
import type {AcquiredRegion,CurvePiece,RegionProfile,Route,SchematicJunctionWitness} from './contracts';
import {activeExclusionRects,boxesOverlap,dist,dot,pointAt,sliceCurveFraction,sliceSourceIntervals,SpatialEnvelopeGrid,sub} from './geometry';

type Marker=SchematicJunctionWitness&{color?:string};
type Touch={piece:CurvePiece;t:number;arms:Point2D[]};
const color=(s?:string)=>s?.trim().toLowerCase();

function sourceDot(path:CadHarvestedPath):Marker|undefined {
  if(path.content||path.clips?.length||!path.paintingOp.includes('fill')||
    (path.fillAlpha??1)<.99||path.layerName||path.subpaths.length!==1)return;
  const b=pathGeometryBounds(path);
  if(!b)return;
  const radius=(b.width+b.height)/4;
  if(!Number.isFinite(radius)||radius<.55||radius>4||Math.abs(b.width-b.height)>.18*radius)return;
  const point={x:b.x+b.width/2,y:b.y+b.height/2};
  const segments=pathSegments(path).filter(c=>c.kind!=='line'||dist(c.line.a,c.line.b)>1e-8);
  if(!segments.length||dist(pointAt(segments[0],0),pointAt(segments[segments.length-1],1))>radius*.04)return;
  // PDF plotters typically draw dots as cubic outlines, not analytic circles.
  // A single, full, near-round perimeter rejects holes, squares, slivers and partial arcs.
  const samples=[pointAt(segments[0],0),...segments.flatMap(s=>[.125,.25,.375,.5,.625,.75,.875,1].map(t=>pointAt(s,t)))];
  if(samples.some(p=>Math.abs(dist(p,point)-radius)>.09*radius))return;
  let sweep=0,direction=0;
  for(let i=1;i<samples.length;i++){
    const a=sub(samples[i-1],point),c=sub(samples[i],point);
    const d=Math.atan2(a.x*c.y-a.y*c.x,dot(a,c));
    if(Math.abs(d)<1e-8)continue;
    if(direction&&direction!==Math.sign(d))return;
    direction=Math.sign(d);sweep+=d;
  }
  if(Math.abs(Math.abs(sweep)-Math.PI*2)>.04)return;
  return {sourcePathId:path.id,point,radius,color:color(path.fillColor)};
}

function incidence(piece:CurvePiece,marker:Marker,tol:number):Touch|undefined {
  if(piece.curve.kind!=='line')return;
  const {a,b}=piece.curve.line,len=dist(a,b),v=sub(b,a),w=sub(marker.point,a);
  if(len<=1e-8)return;
  const allowed=Math.min(marker.radius*.35,tol);
  const t=dot(v,w)/(len*len);
  if(Math.abs(v.x*w.y-v.y*w.x)/len>allowed)return;
  const edge=sourceDotEndpointRadius(marker.radius);
  if(t*len< -edge||(t-1)*len>edge)return;
  const arms:Point2D[]=[];
  const extent=Math.max(marker.radius*2,tol*2);
  const u={x:v.x/len,y:v.y/len};
  if(t*len>=extent)arms.push({x:-u.x,y:-u.y});
  if((1-t)*len>=extent)arms.push(u);
  // An endpoint under the dot is an endpoint witness. Do not trim/extend its ink.
  if(dist(a,marker.point)<=edge)return {piece,t:0,arms};
  if(dist(b,marker.point)<=edge)return {piece,t:1,arms};
  return {piece,t:Math.max(0,Math.min(1,t)),arms};
}

export function applySourceDotJunctions(
  routes:readonly Route[],pieces:readonly CurvePiece[],allOpen:readonly CurvePiece[],
  acquired:AcquiredRegion,profile:RegionProfile,
):Route[]{
  const box=acquired.input.region.rect,excluded=activeExclusionRects(profile);
  const tol=Math.min(.5,Math.max(.08,profile.tolerancePt));
  const markerBox=(m:Marker,pad=0)=>({x:m.point.x-m.radius-pad,y:m.point.y-m.radius-pad,width:2*(m.radius+pad),height:2*(m.radius+pad)});
  const markers=acquired.paths.flatMap(p=>{
    const m=sourceDot(p);if(!m)return [];
    const b=markerBox(m);
    return b.x>=box.x&&b.y>=box.y&&b.x+b.width<=box.x+box.width&&b.y+b.height<=box.y+box.height&&
      !excluded.some(e=>boxesOverlap(e,b))?[m]:[];
  });
  if(!markers.length)return [...routes];
  const sources=new Map(acquired.paths.map(p=>[p.id,p]));
  const eligible=new Map(pieces.map((p,i)=>[p.id,routes[i]]));
  const grid=new SpatialEnvelopeGrid<Marker>();
  for(const m of markers)grid.insert(m,markerBox(m,tol));
  const incidents=new Map<Marker,Touch[]>(),competing=new Set<Marker>();
  for(const piece of allOpen) {
    if(!piece.paint.includes('stroke')||piece.closed)continue;
    const bound=segmentEnvelope(piece.curve);
    // For very large diagonal paths, scanning sparse markers costs less than traversing empty cells.
    const near=(Math.ceil(bound.width/24)+1)*(Math.ceil(bound.height/24)+1)>markers.length
      ?markers.filter(m=>boxesOverlap(bound,markerBox(m,tol))):grid.query(bound).filter(m=>boxesOverlap(bound,markerBox(m,tol)));
    for(const m of near){
      const source=sources.get(piece.pathId);
      if((source?.strokeAlpha??1)===0)continue;
      if(piece.curve.kind!=='line'){competing.add(m);continue;}
      const touch=incidence(piece,m,tol);if(!touch)continue;
      const candidate=eligible.get(piece.id);
      if(!candidate||candidate.schematicKind!=='unknown'||piece.layer||piece.dashed||piece.clipped||
        piece.paint!=='stroke'||(source?.strokeAlpha??1)<.99||!touch.arms.length||
        (m.color&&color(source?.strokeColor)&&m.color!==color(source?.strokeColor))){
        competing.add(m);continue;
      }
      const list=incidents.get(m)??[];list.push(touch);incidents.set(m,list);
    }
  }
  const cuts=new Map<string,{t:number;witness:SchematicJunctionWitness}[]>();
  for(const m of markers){
    if(competing.has(m)||grid.query(markerBox(m,tol)).some(other=>other!==m&&dist(other.point,m.point)<other.radius+m.radius+tol))continue;
    const touches=incidents.get(m)??[];
    if(touches.length>12)continue; // a crowded/overplotted dot is ambiguous
    const arms=touches.flatMap(t=>t.arms);
    const widths=touches.map(({piece})=>piece.strokeWidth);
    const colors=new Set(touches.map(({piece})=>color(sources.get(piece.pathId)?.strokeColor)).filter(Boolean));
    if(arms.length<3||colors.size>1||Math.max(...widths)-Math.min(...widths)>Math.max(.08,Math.max(...widths)*.18))continue;
    // Multiple rays in the same direction are competing evidence, not extra legs.
    if(arms.some((u,i)=>arms.slice(i+1).some(v=>dot(u,v)>.985)))continue;
    const witness={sourcePathId:m.sourcePathId,point:m.point,radius:m.radius};
    for(const {piece,t} of touches){
      const list=cuts.get(piece.id)??[];list.push({t,witness});cuts.set(piece.id,list);
    }
  }
  return routes.flatMap((r,i)=>{
    const p=pieces[i],found=cuts.get(p.id);
    if(!found?.length)return [r];
    const ordered=found.sort((a,b)=>a.t-b.t);
    const start=ordered[0].t===0?ordered.shift()!.witness:null;
    const end=ordered.at(-1)?.t===1?ordered.pop()!.witness:null;
    const boundaries=[{t:0,witness:start},...ordered,{t:1,witness:end}];
    const source=p.memberIntervals??(p.interval?[p.interval]:undefined);
    return boundaries.slice(1).map((b,i)=>{
      const a=boundaries[i];
      return {...r,id:boundaries.length===2?r.id:JSON.stringify(['schematic-dot-span',r.id,i]),
        curve:sliceCurveFraction(r.curve,a.t,b.t),sourceIntervals:sliceSourceIntervals(source,a.t,b.t),
        schematicKind:'process',schematicJunctions:[a.witness,b.witness]} satisfies Route;
    });
  });
}
