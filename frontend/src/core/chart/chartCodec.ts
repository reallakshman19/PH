import type { Segment,VectorCurve } from './vectorChart';
import { sampleValues,type Axis,type ChartDraft,type ChartExtraction,type Point,type Sample } from './manualChart';
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const str=(v:unknown):v is string=>typeof v==='string';
const num=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
function point(v:unknown):Point|null{
 return obj(v)&&num(v.x)&&num(v.y)?{x:v.x,y:v.y}:null;
}
function axis(v:unknown):Axis|null{
 if(!obj(v)||!str(v.label)||(v.scale!=='linear'&&v.scale!=='log')||!Array.isArray(v.anchors)||v.anchors.length!==2)return null;
 const anchors:Axis['anchors']=[null,null];
 for(let i=0;i<2;i++){const a:unknown=v.anchors[i];if(a===null)continue;if(!obj(a)||!str(a.value))return null;const p=point(a.point);if(!p)return null;anchors[i]={point:p,value:a.value};}
 return {label:v.label,scale:v.scale,anchors,...(num(v.multiplier)&&v.multiplier>0?{multiplier:v.multiplier}:{})};
}
/** Parse ordinary chart data; no quality or review prerequisites. */
export function decodeChartDraft(v:unknown):ChartDraft|null{
 if(!obj(v)||!Array.isArray(v.samples))return null;
 const x=axis(v.x),y=axis(v.y),yRight=v.yRight===undefined?undefined:axis(v.yRight);
 if(!x||!y||yRight===null)return null;
 const samples:Sample[]=[],ids=new Set<number>();
 for(const row of v.samples){
  if(!obj(row)||!num(row.id)||!Number.isSafeInteger(row.id)||row.id<1||ids.has(row.id)||!str(row.series))return null;
  const p=point(row.point);if(!p)return null;
  const s:Sample={id:row.id,series:row.series,point:p};
  for(const k of ['overrideX','overrideY','curveId','category','warning'] as const)if(str(row[k]))s[k]=row[k];
  if(row.yAxis==='left'||row.yAxis==='right')s.yAxis=row.yAxis;
  if(str(row.batchId))s.batchId=row.batchId;
  if(row.queryAxis==='x'||row.queryAxis==='y')s.queryAxis=row.queryAxis;
  if(num(row.queryValue))s.queryValue=row.queryValue;
  if(num(row.pieShare))s.pieShare=row.pieShare;
  if(row.basePoint!==undefined){const base=point(row.basePoint);if(!base)return null;s.basePoint=base;}
  if(typeof row.located==='boolean')s.located=row.located;
  if(row.method==='manual'||row.method==='vector'||row.method==='raster'||row.method==='interpolated')s.method=row.method;
  ids.add(s.id);samples.push(s);
 }
 const extraction=decodeExtraction(v.extraction);
 return {x,y,...(yRight?{yRight}:{}),samples,...(extraction?{extraction}:{})};
}
export function readChartJson(text:string):ChartDraft|null{
 try{const v:unknown=JSON.parse(text);return obj(v)&&v.version===1?decodeChartDraft(v.draft):null;}catch{return null;}
}
/** Import to another crop as editable values, not invented source locations. */
export function detachChartLocations(d:ChartDraft):ChartDraft{
 return {...d,extraction:undefined,x:{...d.x,anchors:[null,null]},y:{...d.y,anchors:[null,null]},...(d.yRight?{yRight:{...d.yRight,anchors:[null,null]}}:{}),samples:d.samples.map(s=>{const v=sampleValues(d,s);return {...s,located:false,overrideX:v.x===null?'':String(v.x),overrideY:v.y===null?'':String(v.y)};})};
}

function decodeCurves(value:unknown):VectorCurve[]|undefined{
 if(!Array.isArray(value))return undefined;
 const out:VectorCurve[]=[];
 for(const row of value){
  if(!obj(row)||!str(row.id)||!str(row.color)||!Array.isArray(row.segments))continue;
  const segments:Segment[]=[];
  for(const raw of row.segments){
   if(!obj(raw))continue;
   const a=point(raw.a),b=point(raw.b);
   if(!a||!b)continue;
   if(raw.kind==='line')segments.push({kind:'line',a,b,...(raw.estimated===true?{estimated:true}:{})});
   if(raw.kind==='cubic'){const c=point(raw.c),d=point(raw.d);if(c&&d)segments.push({kind:'cubic',a,b,c,d});}
  }
  if(!segments.length)continue;
  const curve:VectorCurve={id:row.id,color:row.color,segments};
  if(row.source==='vector'||row.source==='raster')curve.source=row.source;
  if(str(row.name))curve.name=row.name;
  if(str(row.duplicateOf))curve.duplicateOf=row.duplicateOf;
  if(num(row.gaps))curve.gaps=row.gaps;
  if(Array.isArray(row.dash)&&row.dash.every(num))curve.dash=row.dash;
  out.push(curve);
 }
 return out;
}
function decodeExtraction(v:unknown):ChartExtraction|undefined{
 if(!obj(v))return undefined;
 const out:ChartExtraction={};
 if(Array.isArray(v.vectors))out.vectors=decodeCurves(v.vectors);
 if(Array.isArray(v.rasters))out.rasters=decodeCurves(v.rasters);
 if(v.plot===null)out.plot=null;
 else if(obj(v.plot)&&num(v.plot.left)&&num(v.plot.right)&&num(v.plot.top)&&num(v.plot.bottom)&&v.plot.right>v.plot.left&&v.plot.bottom>v.plot.top)out.plot={left:v.plot.left,right:v.plot.right,top:v.plot.top,bottom:v.plot.bottom};
 if(Array.isArray(v.labels))out.labels=v.labels.flatMap(l=>obj(l)&&str(l.text)&&num(l.x)&&num(l.y)?[{text:l.text,x:l.x,y:l.y}]:[]);
 if(obj(v.names))out.names=Object.fromEntries(Object.entries(v.names).filter((entry):entry is [string,string]=>str(entry[1])));
 if(typeof v.bridgeGaps==='boolean')out.bridgeGaps=v.bridgeGaps;
 return out;
}
