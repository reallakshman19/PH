import type {Point2D} from '../cad-geometry/types';
import type {AcquiredRegion,CurvePiece,RegionProfile,Route} from './contracts';
import {dist,dot,sub,lerp,mergeIntervals,pointAt} from './geometry';
import {selectMatching} from './matching';

type Feature={id:string;pathId:string;point:Point2D;port:Point2D;width:number;layer?:string};
type Candidate={left:string;right:string;weight:number;kind:'valve'|'flange';a:Point2D;b:Point2D;pathIds:string[];pieceIds:string[];layer?:string};
const explicitFlange=(s:string|undefined)=>!!s&&/(?:^|[-_ .])flange(?:s)?(?:$|[-_ .])/i.test(s);
const unit=(p:Point2D)=>{const n=Math.hypot(p.x,p.y);return n>1e-9?{x:p.x/n,y:p.y/n}:undefined;};
const midpoint=(a:Point2D,b:Point2D)=>lerp(a,b,.5);
/** Discover native two-port fittings using actual symbol geometry and adjacent open
 * pipe endpoints. This is intentionally separate from the OCR and pipe-width engines.
 * Source paths stay in the acquired scene. No physical dimensions are assigned here. */
export function discoverFittings(acquired:AcquiredRegion,pieces:readonly CurvePiece[],profile:RegionProfile,pipePieces:readonly CurvePiece[]=pieces){
  if(profile.recognizeFittings===false)return {routes:[] as Route[],consumed:new Set<string>()};
  const tol=Math.max(.3,profile.tolerancePt*2),cellSize=Math.max(1,tol),key=(x:number,y:number)=>x+','+y,cell=(x:number)=>Math.floor(x/cellSize);
  const byPath=new Map<string,CurvePiece[]>(),ends=new Map<string,{p:CurvePiece;point:Point2D;other:Point2D}[]>();
  for(const p of pieces){
    const group=byPath.get(p.pathId)??[];group.push(p);byPath.set(p.pathId,group);
  }
  for(const p of pipePieces){
    if(p.closed||p.clipped||p.dashed||p.curve.kind!=='line')continue;
    const {a,b}=p.curve.line;
    for(const [point,other] of [[a,b],[b,a]]){
      const k=key(cell(point.x),cell(point.y)),bucket=ends.get(k)??[];bucket.push({p,point,other});ends.set(k,bucket);
    }
  }
  const connected=(point:Point2D,direction:Point2D,excluded:ReadonlySet<string>)=>{
    for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)
      for(const e of ends.get(key(cell(point.x)+x,cell(point.y)+y))??[]){
        if(excluded.has(e.p.pathId)||dist(e.point,point)>tol)continue;
        const u=unit(sub(e.other,e.point));if(u&&dot(u,direction)>.95)return true;
      }
    return false;
  };
  const triangles:Feature[]=[];
  for(const path of acquired.paths){
    if(path.clips?.length||path.content||!path.subpaths.length||!byPath.has(path.id))continue;
    // Only complete triangle-only paths can be consumed; mixed drawing paths stay untouched.
    const all=path.subpaths.map(s=>{
      if(!s.isClosed||s.operations.some(o=>!['move','line','close'].includes(o.type)))return undefined;
      const points=[...s.points];if(points.length>3&&dist(points[0],points[points.length-1])<1e-7)points.pop();
      return points.length===3?points:undefined;
    });
    if(all.some(p=>!p))continue;
    all.forEach((points,i)=>{
      if(!points)return;
      for(let k=0;k<3;k++){
        const apex=points[k],a=points[(k+1)%3],b=points[(k+2)%3],port=midpoint(a,b),width=dist(a,b),height=dist(apex,port);
        if(width<tol||height<tol||width>profile.maxPairWidthPt*2||height>profile.maxPairWidthPt*2||Math.abs(dist(apex,a)-dist(apex,b))>Math.max(tol,width*.08))continue;
        const base=unit(sub(b,a)),axis=unit(sub(port,apex));
        if(!base||!axis||Math.abs(dot(base,axis))>.12)continue;
        triangles.push({id:path.id+'/'+i,pathId:path.id,point:apex,port,width,layer:path.layerName});
      }
    });
  }
  const candidates:Candidate[]=[];
  const bins=new Map<string,Feature[]>();
  for(const f of triangles){const k=key(cell(f.point.x),cell(f.point.y)),bucket=bins.get(k)??[];bucket.push(f);bins.set(k,bucket);}
  for(const a of triangles)for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(const b of bins.get(key(cell(a.point.x)+x,cell(a.point.y)+y))??[]){
    if(a.id>=b.id||a.layer!==b.layer||dist(a.point,b.point)>tol||Math.abs(a.width-b.width)>Math.max(tol,a.width*.2))continue;
    const u=unit(sub(a.port,a.point)),v=unit(sub(b.port,b.point));if(!u||!v||dot(u,v)>-.97)continue;
    const pathIds=[...new Set([a.pathId,b.pathId])],excluded=new Set(pathIds);
    if(!connected(a.port,u,excluded)||!connected(b.port,v,excluded))continue;
    candidates.push({left:a.id,right:b.id,weight:2/(1+dist(a.point,b.point)),kind:'valve',a:a.port,b:b.port,pathIds,pieceIds:pathIds.flatMap(id=>(byPath.get(id)??[]).map(p=>p.id)),layer:a.layer});
  }
  // Flange symbols: two parallel transverse bars on a named flange layer, connected
  // to pipe endpoints on both sides. Generic parallel strokes alone are not flanges.
  const bars=pieces.filter(p=>explicitFlange(p.layer)&&!p.closed&&!p.clipped&&p.curve.kind==='line'&&(byPath.get(p.pathId)?.length===1))
    .map(p=>({p,a:pointAt(p.curve,0),b:pointAt(p.curve,1),center:midpoint(pointAt(p.curve,0),pointAt(p.curve,1))})).sort((a,b)=>a.center.x-b.center.x);
  for(let i=0;i<bars.length;i++)for(let j=i+1;j<bars.length;j++){
    const a=bars[i],b=bars[j],max=profile.maxPairWidthPt;
    if(b.center.x-a.center.x>max)break;
    if(a.p.layer!==b.p.layer||dist(a.center,b.center)>max)continue;
    const u=unit(sub(b.center,a.center)),v=unit(sub(a.b,a.a)),w=unit(sub(b.b,b.a));
    const width=dist(a.a,a.b),other=dist(b.a,b.b),gap=dist(a.center,b.center);
    if(!u||!v||!w||width<tol||gap<tol||gap>width||Math.abs(width-other)>Math.max(tol,width*.2)||Math.abs(dot(v,w))<.98||Math.abs(dot(u,v))>.12)continue;
    const pathIds=[a.p.pathId,b.p.pathId],excluded=new Set(pathIds);
    if(!connected(a.center,{x:-u.x,y:-u.y},excluded)||!connected(b.center,u,excluded))continue;
    candidates.push({left:a.p.id,right:b.p.id,weight:1/(1+gap/width),kind:'flange',a:a.center,b:b.center,pathIds,pieceIds:[a.p.id,b.p.id],layer:a.p.layer});
  }
  const consumed=new Set<string>(),routes:Route[]=[];
  for(const c of selectMatching(candidates)){
    if(c.pieceIds.some(id=>consumed.has(id)))continue;
    c.pieceIds.forEach(id=>consumed.add(id));
    // Match the adjacent pipe layer if both connections have the same layer; otherwise
    // leave the fitting on its native symbol layer for later explicit editing.
    const adjacent:CurvePiece[]=[];
    for(const at of [c.a,c.b])for(let gx=-1;gx<=1;gx++)for(let gy=-1;gy<=1;gy++){
      for(const entry of ends.get(key(cell(at.x)+gx,cell(at.y)+gy))??[]){
        if(!c.pieceIds.includes(entry.p.id)&&dist(entry.point,at)<=tol)adjacent.push(entry.p);
      }
    }
    const layers=[...new Set(adjacent.map(p=>p.layer))];
    const byPiece=new Map(pieces.map(p=>[p.id,p]));
    const expandedSourceIds=[...new Set(c.pieceIds.flatMap(id=>byPiece.get(id)?.memberIds??[id]))];
    const sourceIntervals=mergeIntervals(c.pieceIds.flatMap(id=>{
      const piece=byPiece.get(id);
      return piece?(piece.memberIntervals??(piece.interval?[piece.interval]:[])):[];
    }));
    routes.push({id:JSON.stringify(['fitting',c.kind,...c.pieceIds.slice().sort()]),kind:'centerline',curve:{kind:'line',line:{a:c.a,b:c.b}},sourceIds:expandedSourceIds,...(sourceIntervals.length?{sourceIntervals}:{}),componentHint:c.kind,layer:layers.length===1?layers[0]:c.layer});
  }
  return {routes,consumed};
}
