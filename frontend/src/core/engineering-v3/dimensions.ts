import type {CadHarvestedPath,Point2D} from '../cad-geometry/types';
import {NativePathScene,type PathPlacement} from '../engineering-canvas/pathScene';
import {pathGeometryBounds} from '../engineering-canvas/pathBounds';
import {pathSegments} from '../engineering-canvas/curveIntersections';
import {transformPoint} from '../cad-geometry/matrix';
import type {RegionResult} from './contracts';
import {dist,dot,sub,lerp,inside,boxesOverlap,activeExclusionRects,sourceClipMayAffectPath,SpatialEnvelopeGrid} from './geometry';

export interface DimensionText {id:string;text:string;center:Point2D;angle?:number}
export interface DimensionCandidate {
  id:string;valueMm:number;routeId:string;labelId:string;dimensionPathId:string;
  offsetPt:number;endpointErrorPt:number;score:number;
  /** Exact split baseline and extension segment IDs; legacy candidates have one baseline. */
  dimensionPathIds?:readonly [string,string];
  witnessPathIds?:readonly [string,string];
}
const WRITTEN_DIMENSION=/^(\d+(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)\s*(mm|cm|m|in|")?$/i;
/** Bare numbers use the explicitly selected drawing unit. No bore/tag parsing here. */
export function parseLengthMm(text:string,unit:'mm'|'cm'|'m'|'in'='mm'):number|undefined{
  const m=text.trim().match(WRITTEN_DIMENSION);
  if(!m)return;
  const value=Number(m[1].replace(/,/g,'')),suffix=(m[2]?.toLowerCase()??unit);
  const multiplier=suffix==='m'?1000:suffix==='cm'?10:suffix==='in'||suffix==='"'?25.4:1;
  return Number.isFinite(value)&&value>0?value*multiplier:undefined;
}
export function dimensionTexts(result:RegionResult):DimensionText[]{
  const excluded=activeExclusionRects(result.profile);
  const keep=(center:Point2D)=>!excluded.some(b=>inside(center,b));
  const rows:DimensionText[]=result.acquired.text
    .map(t=>({id:t.id,text:t.text,center:{x:t.x+t.width/2,y:t.y+t.height/2},angle:t.angleRad}))
    .filter(r=>keep(r.center));
  const rowGrid=new SpatialEnvelopeGrid<DimensionText>(20);
  for(const r of rows)rowGrid.insert(r,{x:r.center.x,y:r.center.y,width:0,height:0});
  for(const [i,c] of result.acquired.ocr.entries()){
    if(c.kind!=='text')continue;
    const center=transformPoint({x:c.width/2,y:c.height/2},c.matrix);
    if(!keep(center))continue;
    const radius=Math.max(2,c.height);
    if(rowGrid.query({x:center.x-radius,y:center.y-radius,width:2*radius,height:2*radius})
      .some(r=>r.text.trim()===c.text.trim()&&dist(r.center,center)<radius))continue;
    const entry={id:c.source?.targetId??'ocr/'+i,text:c.text,center};
    rows.push(entry);
    rowGrid.insert(entry,{x:center.x,y:center.y,width:0,height:0});
  }
  return rows;
}
function bounds(a:Point2D,b:Point2D,padding=0){return {x:Math.min(a.x,b.x)-padding,y:Math.min(a.y,b.y)-padding,width:Math.abs(a.x-b.x)+2*padding,height:Math.abs(a.y-b.y)+2*padding};}
type DimensionLine={id:string;a:Point2D;b:Point2D;isoStyle?:{width:number;color?:string;layer?:string}};
type NumericLabel=DimensionText&{value:number};
const cross=(a:Point2D,b:Point2D)=>a.x*b.y-a.y*b.x;
const diagonalBaselineCos=Math.cos(3*Math.PI/180);
const obliqueSinMin=Math.sin(15*Math.PI/180),obliqueSinMax=Math.cos(8*Math.PI/180);
const sameStyle=(a:DimensionLine,b:DimensionLine)=>a.isoStyle&&b.isoStyle&&
  a.isoStyle.color===b.isoStyle.color&&a.isoStyle.layer===b.isoStyle.layer&&
  Math.abs(a.isoStyle.width-b.isoStyle.width)<=Math.max(.04,.15*Math.max(a.isoStyle.width,b.isoStyle.width));

/** Intersect only ink actually represented by both finite segments. */
function finiteIntersection(a:Point2D,b:Point2D,c:Point2D,d:Point2D):Point2D|undefined{
  const u=sub(b,a),v=sub(d,c),offset=sub(c,a),det=cross(u,v);
  if(Math.abs(det)<1e-9)return;
  const t=cross(offset,v)/det,j=cross(offset,u)/det,epsilon=1e-7;
  if(t< -epsilon||j< -epsilon||t>1+epsilon||j>1+epsilon)return;
  return lerp(a,b,Math.max(0,Math.min(1,t)));
}

function sourceDimensionLines(p:CadHarvestedPath,iso:boolean):DimensionLine[]{
  const pieces=pathSegments(p);
  const style=iso&&p.paintingOp==='stroke'&&!p.dashArray?.some(n=>n>0)&&(p.strokeAlpha??1)>0&&
    !sourceClipMayAffectPath(p,pieces)?{width:p.strokeWidth,color:p.strokeColor,layer:p.layerName}:undefined;
  return pieces.flatMap((s,i)=>{
    if(s.kind!=='line')return [];
    const a=s.line.a,b=s.line.b;
    // A closed two-vertex PDF stroke retraces the same segment, not a
    // second independent witness. Keep both for the unchanged legacy search.
    const prior=pieces[0],duplicate=i===1&&pieces.length===2&&prior.kind==='line'&&
      dist(prior.line.a,b)<1e-7&&dist(prior.line.b,a)<1e-7;
    return [{id:p.id+'/'+i,a,b,isoStyle:duplicate?undefined:style}];
  });
}

function splitIsoCandidates(
  routeId:string,a:Point2D,b:Point2D,u:Point2D,n:Point2D,length:number,
  lines:readonly DimensionLine[],texts:SpatialEnvelopeGrid<DimensionText>,
  numeric:ReadonlyMap<string,NumericLabel>,widths:ReadonlyMap<string,{width:number;height:number}>,
  maxOffset:number,labelDistance:number,tol:number,
):DimensionCandidate[]{
  const nearbyLabels=texts.query(bounds(a,b,maxOffset+labelDistance));
  if(!nearbyLabels.some(label=>numeric.has(label.id)&&widths.has(label.id)))return [];
  const toLocal=(p:Point2D)=>{const q=sub(p,a);return {x:dot(q,u),y:dot(q,n)};};
  const endTol=Math.min(2,tol),baselineTol=Math.min(.4,endTol*.3);
  const parts=lines.filter(l=>l.isoStyle&&dist(l.a,l.b)>endTol).map(l=>{
    const p=toLocal(l.a),q=toLocal(l.b),[lo,hi]=p.x<=q.x?[p,q]:[q,p],dir=sub(hi,lo);
    return {...l,lo,hi,dir,len:dist(lo,hi)};
  });
  const baselines=parts.filter(p=>p.dir.x/p.len>=diagonalBaselineCos&&
    Math.abs((p.lo.y+p.hi.y)/2)>endTol&&Math.abs((p.lo.y+p.hi.y)/2)<=maxOffset);
  const oblique=parts.filter(p=>Math.abs(p.dir.y/p.len)>=obliqueSinMin&&Math.abs(p.dir.y/p.len)<=obliqueSinMax);
  if(baselines.length<2||oblique.length<2)return [];
  const found:DimensionCandidate[]=[];
  const first={x:0,y:0},last={x:length,y:0};
  const baselineAligned=(edge:typeof parts[number],other:typeof parts[number])=>
    sameStyle(edge,other)&&dot(edge.dir,other.dir)/(edge.len*other.len)>=diagonalBaselineCos&&
    [other.lo,other.hi].every(p=>Math.abs(cross(edge.dir,sub(p,edge.lo)))/edge.len<=baselineTol);
  function witnesses(part:typeof parts[number],outer:Point2D,t:number){
    return oblique.flatMap(w=>{
      const onBase=finiteIntersection(part.lo,part.hi,w.lo,w.hi);
      if(!onBase||dist(onBase,outer)>endTol)return [];
      // A witness may terminate on either side of the endpoint, but it must
      // reach the finite route axis or land on its endpoint within the same tolerance.
      const onAxis=finiteIntersection(first,last,w.lo,w.hi);
      const endpoint={x:t,y:0};
      const reached=onAxis??([w.lo,w.hi].filter(p=>dist(p,endpoint)<=endTol)
        .sort((p,q)=>dist(p,endpoint)-dist(q,endpoint))[0]);
      if(!reached||dist(reached,endpoint)>endTol)return [];
      return [{w,onBase,reached,shift:sub(onBase,reached),error:dist(reached,endpoint)+dist(onBase,outer)}];
    });
  }

  for(const label of nearbyLabels){
    const printed=numeric.get(label.id),extent=widths.get(label.id);
    if(!printed||!extent)continue;
    if(label.angle!==undefined&&Math.abs(Math.cos(label.angle)*u.x+Math.sin(label.angle)*u.y)<Math.cos(20*Math.PI/180))continue;
    const at=toLocal(label.center),width=Math.abs(u.x)*extent.width+Math.abs(u.y)*extent.height;
    if(!Number.isFinite(width)||width<=0)continue;
    const near=(end:Point2D)=>Math.abs(end.y-at.y)<=labelDistance&&Math.abs(end.x-at.x)<=width*.8+endTol;
    const left=baselines.filter(l=>l.hi.x<at.x&&near(l.hi));
    const right=baselines.filter(r=>r.lo.x>at.x&&near(r.lo));
    for(const l of left)for(const r of right){
      if(!baselineAligned(l,r))continue;
      const gap=r.lo.x-l.hi.x,mid=(r.lo.x+l.hi.x)/2,offset=(r.lo.y+l.hi.y)/2;
      if(gap<Math.max(endTol,width*.45)||gap>width*1.25+2*endTol||
        Math.abs(at.x-mid)>Math.max(endTol,width*.2))continue;
      if(nearbyLabels.some(other=>{
        if(other.id===label.id)return false;
        const p=toLocal(other.center);
        return p.x>l.hi.x&&p.x<r.lo.x&&Math.abs(p.y-offset)<=labelDistance;
      }))continue;
      if(baselines.some(c=>c.id!==l.id&&c.id!==r.id&&c.lo.x<mid&&c.hi.x>mid&&baselineAligned(l,c)))continue;
      const w1=witnesses(l,l.lo,0),w2=witnesses(r,r.hi,length);
      if(w1.length!==1||w2.length!==1)continue;
      const x=w1[0],y=w2[0],len1=dist(x.onBase,x.reached),len2=dist(y.onBase,y.reached);
      if(x.w.id===y.w.id||!sameStyle(x.w,y.w)||len1<=endTol||len2<=endTol||
        dot(x.shift,y.shift)/(len1*len2)<diagonalBaselineCos||dist(x.shift,y.shift)>endTol)continue;
      const endpointErrorPt=x.error+y.error,labelError=Math.hypot(at.x-mid,at.y-offset);
      const baseline=[l.id,r.id] as const,witness=[x.w.id,y.w.id] as const;
      found.push({id:JSON.stringify(['iso-split',routeId,...baseline,...witness,label.id]),
        routeId,labelId:label.id,valueMm:printed.value,dimensionPathId:[...baseline,...witness].find(id=>id.startsWith('ctx-path/'))??l.id,
        dimensionPathIds:baseline,witnessPathIds:witness,offsetPt:Math.abs(offset),endpointErrorPt,score:1/(1+labelError+endpointErrorPt)});
    }
  }
  return found;
}

export interface DimensionOptions {unit?:'mm'|'cm'|'m'|'in';maxOffsetPt?:number;labelDistancePt?:number;endpointTolerancePt?:number}
/** Rank written dimension candidates using a parallel witness line, extension geometry
 * at both ends, and projected endpoint correspondence. Candidate output never overwrites edits.
 */
export function findDimensionCandidates(
  result:RegionResult,
  options:DimensionOptions={},
  relatedLabels:readonly (DimensionText & {value:number})[]=[],
):DimensionCandidate[]{
  const texts=dimensionTexts(result),iso=result.profile.view==='isometric';
  const labels=[...texts.flatMap(t=>{const value=parseLengthMm(t.text,options.unit);return value===undefined?[]:[{...t,value}];}),...relatedLabels];
  const paths=result.acquired.paths.flatMap(p=>{const b=pathGeometryBounds(p);return b?[{...p,bounds:b}]:[];});
  const scene=new NativePathScene(paths),placements=new Map<string,PathPlacement>();
  const cache=new Map<string,DimensionLine[]>();
  const linesIn=(rect:ReturnType<typeof bounds>)=>scene.query(rect,placements).flatMap(({shape:p})=>{
    let lines=cache.get(p.id);
    if(!lines){
      lines=sourceDimensionLines(p,iso);
      cache.set(p.id,lines);
    }
    return lines;
  }).filter(l=>Math.max(l.a.x,l.b.x)>=rect.x&&Math.min(l.a.x,l.b.x)<=rect.x+rect.width&&Math.max(l.a.y,l.b.y)>=rect.y&&Math.min(l.a.y,l.b.y)<=rect.y+rect.height);
  const maxOffset=options.maxOffsetPt??50,labelDistance=options.labelDistancePt??12,tol=options.endpointTolerancePt??2;
  const labelGrid=new SpatialEnvelopeGrid<typeof labels[number]>(Math.max(24,labelDistance*2));
  for(const label of labels)labelGrid.insert(label,{x:label.center.x,y:label.center.y,width:0,height:0});
  const out:DimensionCandidate[]=[],split:DimensionCandidate[]=[];
  const textGrid=new SpatialEnvelopeGrid<DimensionText>(Math.max(24,labelDistance*2));
  const numeric=new Map(labels.map(t=>[t.id,t]));
  const widths=new Map(result.acquired.text.map(t=>[t.id,{width:t.width,height:t.height}]));
  if(iso)for(const t of [...texts,...relatedLabels]){
    textGrid.insert(t,{x:t.center.x,y:t.center.y,width:0,height:0});
  }
  for(const r of result.routes){
    if(r.curve.kind!=='line')continue;
    const {a,b}=r.curve.line,d=sub(b,a),length=dist(a,b);
    if(length<1e-8)continue;
    const u={x:d.x/length,y:d.y/length},n={x:-u.y,y:u.x};
    const lines=linesIn(bounds(a,b,maxOffset+tol));
    if(iso&&numeric.size)split.push(...splitIsoCandidates(r.id,a,b,u,n,length,lines,textGrid,numeric,widths,maxOffset,labelDistance,tol));
    for(const l of lines){
      const v=sub(l.b,l.a),len=dist(l.a,l.b);
      if(len<1e-8||Math.abs(dot(v,u)/len)<Math.cos(3*Math.PI/180))continue;
      const ax=dot(sub(l.a,a),u),bx=dot(sub(l.b,a),u);
      const [lo,hi]=[ax,bx].sort((x,y)=>x-y);
      const offset=(dot(sub(l.a,a),n)+dot(sub(l.b,a),n))/2;
      if(Math.abs(offset)<tol||Math.abs(offset)>maxOffset||Math.abs(lo)>tol||Math.abs(hi-length)>tol)continue;
      const witness=(t:number)=>{const base={x:a.x+u.x*t,y:a.y+u.y*t},end={x:base.x+n.x*offset,y:base.y+n.y*offset};return linesIn(bounds(base,end,tol)).some(w=>{
        const wv=sub(w.b,w.a),wl=dist(w.a,w.b);
        if(wl<1e-8||Math.abs(dot(wv,n)/wl)<Math.cos(8*Math.PI/180))return false;
        const x1=dot(sub(w.a,a),u),x2=dot(sub(w.b,a),u);
        if(Math.abs(x1-t)>tol||Math.abs(x2-t)>tol)return false;
        const [y1,y2]=[dot(sub(w.a,a),n),dot(sub(w.b,a),n)].sort((x,y)=>x-y);
        return y1<=Math.min(0,offset)+tol&&y2>=Math.max(0,offset)-tol;
      });};
      if(!witness(0)||!witness(length))continue;
      for(const label of labelGrid.query(bounds(l.a,l.b,labelDistance+tol))){
        const q=dot(sub(label.center,a),u),normal=dot(sub(label.center,a),n);
        if(q<lo-tol||q>hi+tol||Math.abs(normal-offset)>labelDistance)continue;
        const labelError=dist(label.center,lerp(l.a,l.b,.5)),endError=Math.abs(lo)+Math.abs(hi-length);
        out.push({id:JSON.stringify([r.id,l.id,label.id]),valueMm:label.value,routeId:r.id,labelId:label.id,dimensionPathId:l.id,offsetPt:Math.abs(offset),endpointErrorPt:endError,score:1/(1+labelError+endError)});
      }
    }
  }
  const count=(id:(c:DimensionCandidate)=>string)=>{
    const m=new Map<string,number>();
    for(const c of split){const key=id(c);m.set(key,(m.get(key)??0)+1);}
    return m;
  };
  const byRoute=count(c=>c.routeId),byLabel=count(c=>c.labelId);
  const usedRoutes=new Set(out.map(c=>c.routeId)),usedLabels=new Set(out.map(c=>c.labelId));
  out.push(...split.filter(c=>byRoute.get(c.routeId)===1&&byLabel.get(c.labelId)===1&&
    !usedRoutes.has(c.routeId)&&!usedLabels.has(c.labelId)));
  return out.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
}

/** Associate uniquely matched labels and routes; competing candidates are returned separately.
 * User overrides can replace or remove any association without changing OCR.
 */
export function associateLengths(candidates:readonly DimensionCandidate[],overrides:Readonly<Record<string,number|undefined>>={}){
  const byRoute=new Map<string,DimensionCandidate[]>(),byLabel=new Map<string,Set<string>>();
  for(const c of candidates){
    const group=byRoute.get(c.routeId)??[];group.push(c);byRoute.set(c.routeId,group);
    const ids=byLabel.get(c.labelId)??new Set<string>();ids.add(c.routeId);byLabel.set(c.labelId,ids);
  }
  const lengths:Record<string,number>={},ambiguous:DimensionCandidate[]=[];
  for(const [id,group] of byRoute){
    if(Object.hasOwn(overrides,id))continue;
    const values=new Set(group.map(c=>c.valueMm));
    if(values.size===1&&group.every(c=>byLabel.get(c.labelId)?.size===1))lengths[id]=group[0].valueMm;
    else ambiguous.push(...group);
  }
  for(const [id,value] of Object.entries(overrides))if(value!==undefined&&Number.isFinite(value)&&value>0)lengths[id]=value;
  return {lengths,ambiguous};
}

export interface IsoDimensionWitnessRay {
  sourceSegmentId:string;
  /** Intersection with the actual painted baseline end, not an inferred pipe reference. */
  baselinePoint:Point2D;
  /** The observed finite endpoint of the witness toward the measurement reference. */
  observedEnd:Point2D;
  direction:Point2D;
}
export interface IsoDimensionSpan {
  id:string;
  labelId:string;
  printedText:string;
  /** Only a suffix present in the source text, never an assumed document unit. */
  printedUnit?:string;
  baselineSegmentIds:readonly string[];
  baselineStart:Point2D;
  baselineEnd:Point2D;
  witnesses:readonly [IsoDimensionWitnessRay,IsoDimensionWitnessRay];
}

interface BaselineChain {
  ordered:{line:DimensionLine;lo:Point2D;hi:Point2D}[];
  u:Point2D;
}

function collinearChains(lines:readonly DimensionLine[],tol:number):BaselineChain[]{
  const endpoints=new SpatialEnvelopeGrid<{i:number;at:Point2D}>();
  for(const [i,l] of lines.entries())for(const at of [l.a,l.b])endpoints.insert({i,at},bounds(at,at));
  const neighbors=lines.map((line,i)=>{
    const u=sub(line.b,line.a),len=dist(line.a,line.b);
    return [line.a,line.b].map(at=>{
      const candidates=endpoints.query(bounds(at,at,tol)).filter(e=>{
        if(e.i===i||dist(at,e.at)>tol)return false;
        const other=lines[e.i],v=sub(other.b,other.a);
        return sameStyle(line,other)&&Math.abs(dot(u,v))/(len*dist(other.a,other.b))>=diagonalBaselineCos&&
          Math.abs(cross(u,sub(e.at,at)))/len<=tol;
      });
      return [...new Set(candidates.map(e=>e.i))];
    });
  });
  const seen=new Set<number>(),out:BaselineChain[]=[];
  for(const i of lines.keys()){
    if(seen.has(i))continue;
    const queue=[i];seen.add(i);
    for(let k=0;k<queue.length;k++)for(const j of neighbors[queue[k]].flat()){
      if(!seen.has(j)){queue.push(j);seen.add(j);}
    }
    if(queue.length<2||queue.some(j=>neighbors[j].some(end=>end.length>1)))continue;
    const component=queue.map(j=>lines[j]).sort((a,b)=>dist(b.a,b.b)-dist(a.a,a.b)||a.id.localeCompare(b.id));
    const first=component[0],v=sub(first.b,first.a),length=dist(first.a,first.b);
    if(component.some(p=>!sameStyle(first,p)||[p.a,p.b].some(q=>Math.abs(cross(v,sub(q,first.a)))/length>tol)))continue;
    const sign=v.x< -1e-8||Math.abs(v.x)<=1e-8&&v.y<0?-1:1;
    const u={x:sign*v.x/length,y:sign*v.y/length};
    const ord=(p:Point2D)=>dot(sub(p,first.a),u);
    const ordered=component.map(line=>
      ord(line.a)<=ord(line.b)?{line,lo:line.a,hi:line.b}:{line,lo:line.b,hi:line.a})
      .sort((a,b)=>ord(a.lo)-ord(b.lo)||a.line.id.localeCompare(b.line.id));
    if(ordered.slice(1).some((q,j)=>dist(ordered[j].hi,q.lo)>tol))continue;
    out.push({ordered,u});
  }
  return out;
}

/** Collect source-only pen and text evidence. These spans are deliberately not
 * length candidates: an unpainted witness reference or fragmented pipe chain
 * must be resolved separately before any physical association. */
export function findIsoDimensionSpans(
  result:RegionResult,options:Pick<DimensionOptions,'labelDistancePt'|'endpointTolerancePt'>={},
):IsoDimensionSpan[]{
  if(result.profile.view!=='isometric')return [];
  const labelDistance=Math.min(12,options.labelDistancePt??12),endTol=Math.min(2,options.endpointTolerancePt??2);
  const joinTol=Math.max(.015,Math.min(.35,result.profile.tolerancePt));
  if(labelDistance<=joinTol||endTol<=0)return [];
  const crop=result.acquired.input.region.rect,masks=activeExclusionRects(result.profile);
  const lines=result.acquired.paths.flatMap(p=>sourceDimensionLines(p,true)).filter(l=>
    l.isoStyle&&dist(l.a,l.b)>joinTol*2&&inside(l.a,crop)&&inside(l.b,crop)&&
    !masks.some(m=>boxesOverlap(m,bounds(l.a,l.b))));
  const chain=collinearChains(lines,joinTol);
  if(!chain.length)return [];
  const nativeById=new Map(result.acquired.text.map(t=>[t.id,t]));
  const textGrid=new SpatialEnvelopeGrid<DimensionText>();
  for(const row of dimensionTexts(result))textGrid.insert(row,bounds(row.center,row.center));
  const segmentGrid=new SpatialEnvelopeGrid<DimensionLine>();
  for(const line of lines)segmentGrid.insert(line,bounds(line.a,line.b));
  const output:IsoDimensionSpan[]=[];
  for(const {ordered,u} of chain){
    const first=ordered[0],last=ordered[ordered.length-1],baseStart=first.lo,baseEnd=last.hi;
    const spanPt=dot(sub(baseEnd,baseStart),u),normal={x:-u.y,y:u.x};
    const occupants=textGrid.query(bounds(baseStart,baseEnd,labelDistance)).filter(t=>{
      const offset=sub(t.center,baseStart),q=dot(offset,u);
      return q>joinTol&&q<spanPt-joinTol&&Math.abs(dot(offset,normal))<=labelDistance;
    });
    if(occupants.length!==1)continue;
    const label=occupants[0],native=nativeById.get(label.id),token=label.text.trim().match(WRITTEN_DIMENSION);
    if(!native||!token||Math.abs(dot(sub(label.center,baseStart),normal))<=joinTol)continue;
    const ray=(part:typeof first,edge:Point2D)=>{
      return segmentGrid.query(bounds(edge,edge,endTol)).flatMap(w=>{
        const length=dist(w.a,w.b),along=Math.abs(dot(sub(w.b,w.a),normal))/length;
        if(along<obliqueSinMin||along>obliqueSinMax)return [];
        const baselinePoint=finiteIntersection(part.lo,part.hi,w.a,w.b);
        if(!baselinePoint||dist(baselinePoint,edge)>endTol)return [];
        const d1=dist(baselinePoint,w.a),d2=dist(baselinePoint,w.b);
        if(Math.abs(d1-d2)<=endTol)return [];
        const observedEnd=d1>d2?w.a:w.b,size=Math.max(d1,d2),d=sub(observedEnd,baselinePoint);
        return [{style:w,evidence:{sourceSegmentId:w.id,baselinePoint,observedEnd,direction:{x:d.x/size,y:d.y/size}}}];
      });
    };
    const left=ray(first,baseStart),right=ray(last,baseEnd);
    if(left.length!==1||right.length!==1)continue;
    const l=left[0],r=right[0];
    if(l.style.id===r.style.id||!sameStyle(l.style,r.style)||
      dot(l.evidence.direction,r.evidence.direction)<diagonalBaselineCos)continue;
    const baselineSegmentIds=ordered.map(q=>q.line.id),witnesses=[l.evidence,r.evidence] as const;
    output.push({id:JSON.stringify(['iso-dimension-span',...baselineSegmentIds,l.style.id,r.style.id,label.id]),
      labelId:label.id,printedText:label.text, ...(token[2]?{printedUnit:token[2]}:{}),
      baselineSegmentIds,baselineStart:baseStart,baselineEnd:baseEnd,witnesses});
  }
  const owners=new Map<string,number>();
  for(const span of output)owners.set(span.labelId,(owners.get(span.labelId)??0)+1);
  return output.filter(span=>owners.get(span.labelId)===1).sort((a,b)=>a.id.localeCompare(b.id));
}
