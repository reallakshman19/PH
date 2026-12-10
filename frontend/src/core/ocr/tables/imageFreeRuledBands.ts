import type {PdfRect} from '../types';
import type {RuledComponent} from '../../../../packages/table-pro/src/ruledComponents.js';
import {ruleCoverage,straightRuleAxes} from './ocrStraightRuleGeometry';
const right=(r:PdfRect)=>r.x+r.width,bottom=(r:PdfRect)=>r.y+r.height;
const overlaps=(a:PdfRect,b:PdfRect)=>a.x<right(b)&&right(a)>b.x&&a.y<bottom(b)&&bottom(a)>b.y;

/** Keep independent native form bands when verified raster placements occupy
 * another part of one connected grid. Cut only at a full-width measured rule.
 * Image-bearing bands remain on the established OCR/image path. No invented
 * separators or text-only inference of a physical form boundary. */
export function imageFreeRuledBands(components:readonly RuledComponent[],images:readonly PdfRect[],tolerance:number):RuledComponent[]{
 if(!images.length)return [...components];
 return components.flatMap(component=>{
  const {region,lines}=component,inside=images.filter(i=>overlaps(i,region));
  if(!inside.length)return [component];
  const {y}=straightRuleAxes(lines,tolerance);
  const edges=y.filter(at=>at>=region.y-tolerance&&at<=bottom(region)+tolerance&&ruleCoverage(lines,true,at,region.x,right(region),tolerance)>=.9);
  if(edges.length<3)return [];
  const clean:{start:number;end:number}[]=[];
  for(let i=0;i+1<edges.length;i++){
   const start=edges[i],end=edges[i+1];
   const band={x:region.x,y:start,width:region.width,height:end-start};
   if(inside.some(image=>overlaps(image,band)))continue;
   const previous=clean.at(-1);
   if(previous&&Math.abs(previous.end-start)<=tolerance)previous.end=end;
   else clean.push({start,end});
  }
  return clean.flatMap(({start,end})=>{
   const band={x:region.x,y:start,width:region.width,height:end-start};
   const clipped=lines.flatMap(line=>{
    if(Math.abs(line.y1-line.y2)<=tolerance){
     const at=(line.y1+line.y2)/2;
     return at>=start-tolerance&&at<=end+tolerance?[line]:[];
    }
    if(Math.abs(line.x1-line.x2)>tolerance)return [];
    const low=Math.max(start,Math.min(line.y1,line.y2)),high=Math.min(end,Math.max(line.y1,line.y2));
    return high-low>tolerance?[{...line,y1:low,y2:high}]:[];
   });
   const axes=straightRuleAxes(clipped,tolerance);
   return axes.x.length>=3&&axes.y.length>=3?[{region:band,lines:clipped}]:[];
  });
 });
}
