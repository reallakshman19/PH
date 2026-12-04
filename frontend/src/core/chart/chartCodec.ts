import type { Axis,ChartDraft,Point,Sample } from './manualChart';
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
 return {label:v.label,scale:v.scale,anchors};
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
  for(const k of ['overrideX','overrideY','curveId','category'] as const)if(str(row[k]))s[k]=row[k];
  if(row.yAxis==='left'||row.yAxis==='right')s.yAxis=row.yAxis;
  if(row.basePoint!==undefined){const base=point(row.basePoint);if(!base)return null;s.basePoint=base;}
  if(typeof row.located==='boolean')s.located=row.located;
  if(row.method==='manual'||row.method==='vector'||row.method==='raster'||row.method==='interpolated')s.method=row.method;
  ids.add(s.id);samples.push(s);
 }
 return {x,y,...(yRight?{yRight}:{}),samples};
}
export function readChartJson(text:string):ChartDraft|null{
 try{const v:unknown=JSON.parse(text);return obj(v)&&v.version===1?decodeChartDraft(v.draft):null;}catch{return null;}
}
/** Import to another crop as editable values, not invented source locations. */
export function detachChartLocations(d:ChartDraft):ChartDraft{
 return {...d,samples:d.samples.map(s=>({...s,located:false}))};
}
