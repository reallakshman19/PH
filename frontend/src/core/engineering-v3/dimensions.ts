import type {Point2D} from '../cad-geometry/types';
import {NativePathScene,type PathPlacement} from '../engineering-canvas/pathScene';
import {pathGeometryBounds} from '../engineering-canvas/pathBounds';
import {pathSegments} from '../engineering-canvas/curveIntersections';
import {transformPoint} from '../cad-geometry/matrix';
import type {RegionResult} from './contracts';
import {dist,dot,sub,lerp,inside,activeExclusionRects,SpatialEnvelopeGrid} from './geometry';

export interface DimensionText {id:string;text:string;center:Point2D;angle?:number}
export interface DimensionCandidate {
  id:string;valueMm:number;routeId:string;labelId:string;dimensionPathId:string;
  offsetPt:number;endpointErrorPt:number;score:number;
}
/** Bare numbers use the explicitly selected drawing unit. No bore/tag parsing here. */
export function parseLengthMm(text:string,unit:'mm'|'cm'|'m'|'in'='mm'):number|undefined{
  const m=text.trim().match(/^(\d+(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)\s*(mm|cm|m|in|")?$/i);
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
export interface DimensionOptions {unit?:'mm'|'cm'|'m'|'in';maxOffsetPt?:number;labelDistancePt?:number;endpointTolerancePt?:number}
/** Rank written dimension candidates using a parallel witness line, extension geometry
 * at both ends, and projected endpoint correspondence. Candidate output never overwrites edits.
 */
export function findDimensionCandidates(
  result:RegionResult,
  options:DimensionOptions={},
  relatedLabels:readonly (DimensionText & {value:number})[]=[],
):DimensionCandidate[]{
  const labels=[...dimensionTexts(result).flatMap(t=>{const value=parseLengthMm(t.text,options.unit);return value===undefined?[]:[{...t,value}];}),...relatedLabels];
  const paths=result.acquired.paths.flatMap(p=>{const b=pathGeometryBounds(p);return b?[{...p,bounds:b}]:[];});
  const scene=new NativePathScene(paths),placements=new Map<string,PathPlacement>();
  const cache=new Map<string,{id:string;a:Point2D;b:Point2D}[]>();
  const linesIn=(rect:ReturnType<typeof bounds>)=>scene.query(rect,placements).flatMap(({shape:p})=>{
    let lines=cache.get(p.id);if(!lines){lines=pathSegments(p).flatMap((s,i)=>s.kind==='line'?[{id:p.id+'/'+i,a:s.line.a,b:s.line.b}]:[]);cache.set(p.id,lines);}return lines;
  }).filter(l=>Math.max(l.a.x,l.b.x)>=rect.x&&Math.min(l.a.x,l.b.x)<=rect.x+rect.width&&Math.max(l.a.y,l.b.y)>=rect.y&&Math.min(l.a.y,l.b.y)<=rect.y+rect.height);
  const maxOffset=options.maxOffsetPt??50,labelDistance=options.labelDistancePt??12,tol=options.endpointTolerancePt??2;
  const labelGrid=new SpatialEnvelopeGrid<typeof labels[number]>(Math.max(24,labelDistance*2));
  for(const label of labels)labelGrid.insert(label,{x:label.center.x,y:label.center.y,width:0,height:0});
  const out:DimensionCandidate[]=[];
  for(const r of result.routes){
    if(r.curve.kind!=='line')continue;
    const {a,b}=r.curve.line,d=sub(b,a),length=dist(a,b);
    if(length<1e-8)continue;
    const u={x:d.x/length,y:d.y/length},n={x:-u.y,y:u.x};
    const lines=linesIn(bounds(a,b,maxOffset+tol));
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
