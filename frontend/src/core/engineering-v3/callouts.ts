import type {Point2D} from '../cad-geometry/types';
import type {PartialPoint3,Axis} from './spatial';
import type {DimensionText} from './dimensions';
import {dist} from './geometry';
export interface CoordinateCallout {id:string;point:Point2D;coordinates:PartialPoint3;text:string}
const number='([+-]?\\d+(?:,\\d{3})*(?:\\.\\d+)?)';
/** Read explicitly labelled plant coordinates; don't treat drawing grid labels or
 * unlabelled dimensions as XYZ. Separate aligned E/N/EL text may form one callout. */
export function coordinateCallouts(texts:readonly DimensionText[],rowGapPt=18):CoordinateCallout[]{
 const parts=texts.flatMap(t=>{
  const coordinates:PartialPoint3={};
  const regex=new RegExp('(?:^|\\s)(CL\\.?\\s*EL\\.?|EL(?:EVATION)?\\.?|E(?:ASTING)?|N(?:ORTHING)?)\\s*[:=]?\\s*'+number+'(?=\\s|$)','gi');
  for(const m of t.text.matchAll(regex)){const key=m[1].toUpperCase().replace(/[. ]/g,''),axis:Axis=key==='E'||key==='EASTING'?'x':key==='N'||key==='NORTHING'?'y':'z',value=Number(m[2].replace(/,/g,''));if(Number.isFinite(value))coordinates[axis]=value;}
  return Object.keys(coordinates).length?[{id:t.id,point:t.center,coordinates,text:t.text}]:[];
 }).sort((a,b)=>a.point.y-b.point.y||a.point.x-b.point.x);
 const out:CoordinateCallout[]=[],used=new Set<string>();
 for(let idx=0;idx<parts.length;idx++){
  const part=parts[idx];
  if(used.has(part.id))continue;
  used.add(part.id);const members=[part],coordinates={...part.coordinates};
  // Only combine complementary axes in a compact, aligned stack. A repeated axis
  // starts a new callout, even if it has the same value.
  for(let j=idx+1;j<parts.length;j++){
   const next=parts[j];
   if(used.has(next.id)||Object.keys(coordinates).length===3)continue;
   const last=members[members.length-1],dy=next.point.y-last.point.y;
   if(dy>rowGapPt)break;
   if(dy<=0||Math.abs(next.point.x-part.point.x)>rowGapPt)continue;
   if(Object.keys(next.coordinates).some(k=>coordinates[k as Axis]!==undefined))continue;
   Object.assign(coordinates,next.coordinates);members.push(next);used.add(next.id);
  }
  out.push({id:JSON.stringify(members.map(m=>m.id)),point:part.point,coordinates,text:members.map(m=>m.text).join(' / ')});
 }
 return out;
}
export function slopeCallouts(texts:readonly DimensionText[]){
 return texts.flatMap(t=>{const m=t.text.match(/\bSLOPE\s+(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/i);if(!m||Number(m[2])<=0)return [];return [{id:t.id,point:t.center,text:t.text,ratio:Number(m[1])/Number(m[2])}];});
}
export function nearbyCallouts(callouts:readonly CoordinateCallout[],point:Point2D){
 return [...callouts].sort((a,b)=>dist(a.point,point)-dist(b.point,point)||a.id.localeCompare(b.id));
}
