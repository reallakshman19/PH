import type {SourceScene} from '../../cad-geometry/sourceScene';
import type {NativeTableRun} from '../../document-source/nativeTableRuns';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import type {OcrAffineTransform,OcrTableBlock,PdfRect} from '../types';
import {nativeRulingSegments} from '../tables/nativeRulingProjection';
import type {WriterTableCellStyle} from '../../writer-v2/types';
const right=(r:PdfRect)=>r.x+r.width,bottom=(r:PdfRect)=>r.y+r.height;
const area=(r:PdfRect)=>r.width*r.height;
const contains=(a:PdfRect,b:PdfRect,t:number)=>a.x<=b.x+t&&a.y<=b.y+t&&right(a)>=right(b)-t&&bottom(a)>=bottom(b)-t;
/** Only explicitly painted, axis-aligned rectangles with opaque fill qualify.
 * Avoid treating arbitrary paths, page backgrounds or stroke bounds as shading.
 * Coordinates are the shared displayed source scene, not another PDF parser. */
export function applyNativeTableAppearance(table:OcrTableBlock,scene:SourceScene,tolerance:number,words:readonly NativeTableRun[]=[],transform?:OcrAffineTransform):OcrTableBlock{
 const fills=scene.paths.flatMap(path=>{
  if(!path.fillColor||!/^#[0-9a-f]{6}$/i.test(path.fillColor)||path.fillAlpha!==undefined&&path.fillAlpha!==1||path.clips?.length||path.subpaths.length!==1)return [];
  if(!/fill/i.test(path.paintingOp))return [];
  const sub=path.subpaths[0],pts=sub.operations.flatMap(op=>op.type==='move'||op.type==='line'?[op.point]:[]);
  if(!sub.isClosed||pts.length<4||pts.length>5||sub.operations.some(op=>op.type==='curve'))return [];
  const x=Math.min(...pts.map(p=>p.x)),y=Math.min(...pts.map(p=>p.y));
  const rect={x,y,width:Math.max(...pts.map(p=>p.x))-x,height:Math.max(...pts.map(p=>p.y))-y};
  if(area(rect)<=0||area(rect)>area(table.rect)*1.05||!contains(table.rect,rect,tolerance))return [];
  if(pts.some(p=>Math.min(Math.abs(p.x-x),Math.abs(p.x-right(rect)))>tolerance||Math.min(Math.abs(p.y-y),Math.abs(p.y-bottom(rect)))>tolerance))return [];
  if(new Set(pts.map(p=>(Math.abs(p.x-x)<=tolerance?'l':'r')+(Math.abs(p.y-y)<=tolerance?'t':'b'))).size!==4)return [];
  return [{rect,color:path.fillColor}];
 });
 const byId=new Map(words.map(w=>[w.id,w]));
 const pointScale=transform?Math.hypot(transform[0],transform[1]):1;
 const lines=scene.paths.flatMap(path=>{
  if((path.paintingOp==='fill'||path.paintingOp==='fill-even-odd')&&path.fillColor&&/^#[0-9a-f]{6}$/i.test(path.fillColor)&&(path.fillAlpha===undefined||path.fillAlpha===1)){
   if(path.subpaths.length!==1)return [];
   return path.subpaths.flatMap(sub=>{
    const xs=sub.points.map(p=>p.x),ys=sub.points.map(p=>p.y);
    const width=Math.min(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys));
    if(!Number.isFinite(width)||width<=0)return [];
    return nativeRulingSegments([{...path,subpaths:[sub]}],scene.region).map(line=>({...line,color:path.fillColor!,width,style:'single' as const}));
   });
  }
  if(!path.strokeColor||!/^#[0-9a-f]{6}$/i.test(path.strokeColor)||!Number.isFinite(path.strokeWidth)||path.strokeWidth<=0||path.strokeAlpha!==undefined&&path.strokeAlpha!==1||path.clips?.length||!/stroke/i.test(path.paintingOp))return [];
  const segments:{x1:number;y1:number;x2:number;y2:number;color:string;width:number;style:'single'|'dashed'}[]=[];
  for(const sub of path.subpaths){
   let start:{x:number;y:number}|undefined,previous:{x:number;y:number}|undefined;
   for(const op of sub.operations){
    if(op.type==='move'){start=previous=op.point;continue;}
    const point=op.type==='line'?op.point:op.type==='close'?start:undefined;
    if(previous&&point)segments.push({x1:previous.x,y1:previous.y,x2:point.x,y2:point.y,color:path.strokeColor,width:path.strokeWidth,style:path.dashArray?.length?'dashed':'single'});
    previous=point;
   }
  }
  return segments;
 });
 const side=(axis:'x'|'y',at:number,from:number,to:number)=>{
  const candidates=lines.flatMap(l=>{
   const [a,b,u,v]=axis==='x'?[l.x1,l.x2,l.y1,l.y2]:[l.y1,l.y2,l.x1,l.x2];
   return Math.abs(a-at)<=tolerance&&Math.abs(b-at)<=tolerance&&Math.max(u,v)>=from-tolerance&&Math.min(u,v)<=to+tolerance?[{...l,start:Math.min(u,v),end:Math.max(u,v)}]:[];
  }).sort((a,b)=>a.start-b.start);
  let reached=from;const used:typeof candidates=[];
  for(const line of candidates){if(line.start>reached+tolerance)break;if(line.end>reached){reached=line.end;used.push(line);}if(reached>=to-tolerance)break;}
  const first=used[0];
  return reached>=to-tolerance&&first&&used.every(l=>l.color===first.color&&l.style===first.style&&Math.abs(l.width-first.width)<.01)?
   {color:first.color,width:first.width,style:first.style}:undefined;
 };
 return {...table,rows:table.rows.map(row=>({...row,cells:row.cells.map(cell=>{
  const fill=fills.filter(f=>contains(f.rect,cell.bbox,tolerance)).at(-1);
  const b=cell.bbox;
  const borders={top:side('y',b.y,b.x,right(b)),bottom:side('y',bottom(b),b.x,right(b)),left:side('x',b.x,b.y,bottom(b)),right:side('x',right(b),b.y,bottom(b))};
  const runs=(cell.sourceRunIds??[]).flatMap(id=>byId.has(id)?[byId.get(id)!]:[]);
  const complete=runs.length>0&&runs.length===cell.sourceRunIds?.length;
  const first=runs[0]?.nativeRun;
  const same=(key:'fontFamily'|'bold'|'italic')=>complete&&first?.typography?.[key]!==undefined&&runs.every(w=>w.nativeRun.typography?.[key]===first?.typography?.[key]);
  const style:WriterTableCellStyle={...cell.sourceStyle};
  if(fill)style.backgroundColor=fill.color;
  if(Object.values(borders).some(Boolean))style.borders={...style.borders,...Object.fromEntries(Object.entries(borders).filter(([,v])=>v!==undefined))};
  if(same('fontFamily'))style.fontFamily=first?.typography?.fontFamily;
  if(same('bold'))style.bold=first?.typography?.bold;
  if(same('italic'))style.italic=first?.typography?.italic;
  if(complete&&first&&runs.every(w=>Math.abs(w.nativeRun.height-first.height)<.05))style.fontSize=first.height*pointScale;
  if(complete&&transform){
   const rects=runs.map(w=>projectRectWithAffineTransform(w.bbox,transform));
   const left=Math.min(...rects.map(r=>r.x))-b.x,remaining=right(b)-Math.max(...rects.map(right));
   const top=Math.min(...rects.map(r=>r.y))-b.y,below=bottom(b)-Math.max(...rects.map(bottom));
   const fontHeight=Math.max(tolerance,...rects.map(r=>r.height));
   // A tall merged form cell can carry its label near the bottom; recover
   // the actual vertical role only when the measured margins distinguish it.
   if(top>=-tolerance&&below>=-tolerance&&top+below>fontHeight){
    if(Math.abs(top-below)<=fontHeight*.5)style.verticalAlign='middle';
    else if(top>=below+fontHeight&&below<=fontHeight)style.verticalAlign='bottom';
    else if(below>=top+fontHeight&&top<=fontHeight)style.verticalAlign='top';
   }
   // Preserve the measured leading-side clearance separately from generic
   // symmetric padding. Do not use both ink gaps as fixed padding, which
   // would count the font line box twice and force the row to grow.
   const insets:NonNullable<WriterTableCellStyle['sourceInsets']>={};
   if(top>=-tolerance&&below>=-tolerance){
    if(style.verticalAlign==='bottom'){insets.top=0;insets.bottom=Math.max(0,below);}
    else if(style.verticalAlign==='middle'){insets.top=0;insets.bottom=0;}
    else {style.verticalAlign='top';insets.top=Math.max(0,top);insets.bottom=0;}
   }
   if(left>=-tolerance&&remaining>=-tolerance){
    const evidence=Math.max(tolerance,(first?.height??0)*pointScale);
    if(Math.abs(left-remaining)<=evidence*.25)style.alignment='center';
    else if(left<=evidence&&remaining>left+evidence)style.alignment='left';
    else if(remaining<=evidence&&left>remaining+evidence)style.alignment='right';
    style.padding=Math.max(0,Math.min(left,remaining,evidence*.15));
    // In inferred borderless grids the gutter midpoint is not a painted
    // cell edge. Preserve the measured single-line origin independently
    // of a semantic alignment guess, including short numeric readings.
    const oneLine=Math.max(...rects.map(r=>r.y))<Math.min(...rects.map(bottom));
    if(table.id.startsWith('native-borderless-')&&oneLine){style.sourceAlignment='left';insets.left=Math.max(0,left);insets.right=0;}
    else if(style.alignment==='left'){insets.left=Math.max(0,left);insets.right=0;}
    else if(style.alignment==='right'){insets.left=0;insets.right=Math.max(0,remaining);}
    else if(style.alignment==='center'){insets.left=0;insets.right=0;}
   }
   if(Object.keys(insets).length)style.sourceInsets=insets;
  }
  return Object.keys(style).length?{...cell,sourceStyle:style}:cell;
 })}))};
}
