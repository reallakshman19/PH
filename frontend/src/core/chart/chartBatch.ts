import { formatValue,sampleValues,type ChartDraft,type Sample } from './manualChart';
import { intersectCurve,type VectorCurve } from './vectorChart';
export function batchSamples(d:ChartDraft,curves:VectorCurve[],axis:'x'|'y',values:number[],yAxis:'left'|'right',batchId:string):Sample[]{
 const active=yAxis==='right'?{...d,y:d.yRight??{label:'Y right',scale:'linear' as const,anchors:[null,null] as [null,null]}}:d;
 let id=d.samples.reduce((n,s)=>Math.max(n,s.id),0);
 return values.flatMap(value=>curves.flatMap<Sample>(curve=>{
  const common={series:curve.name??curve.id,curveId:curve.id,yAxis,batchId,queryAxis:axis,queryValue:value};
  let hits:ReturnType<typeof intersectCurve>;
  let warning:string|undefined;
  try{hits=intersectCurve(curve,active,axis,value);}catch(cause){hits=[];warning='Curve reading unavailable: '+(cause instanceof Error?cause.message:String(cause));}
  if(!hits.length)return [{...common,id:++id,point:{x:0,y:0},located:false,method:'manual' as const,...(warning?{warning}:{}),...(axis==='x'?{overrideX:String(value)}:{overrideY:String(value)})}];
  return hits.map(h=>({...common,id:++id,point:h.point,method:h.estimated?'interpolated' as const:curve.source==='raster'||curve.id.startsWith('raster-')?'raster' as const:'vector' as const}));
 }));
}
const csv=(v:string)=>'"'+(/^\s*[=+@-]/.test(v)?"'"+v:v).replace(/"/g,'""')+'"';
/** One column per curve and intersection branch, no collapsing multiple hits.
 * Latest batch only; other samples remain in the editable long-form table. */
export function wideBatch(d:ChartDraft):{headers:string[];rows:(number|null)[][]}|null{
 const last=[...d.samples].reverse().find(s=>s.batchId&&s.queryAxis&&s.queryValue!==undefined);
 if(!last)return null;
 const rows=d.samples.filter(s=>s.batchId===last.batchId&&s.queryAxis===last.queryAxis&&s.queryValue!==undefined);
 const input=last.queryAxis!,output=input==='x'?'y':'x';
 const ids=[...new Set(rows.map(s=>s.curveId??s.series))];
 const values=[...new Set(rows.map(s=>s.queryValue!))].sort((a,b)=>a-b);
 const groups=new Map<string,Map<number,Sample[]>>();
 for(const s of rows){const k=s.curveId??s.series,group=groups.get(k)??new Map<number,Sample[]>();const bucket=group.get(s.queryValue!)??[];bucket.push(s);group.set(s.queryValue!,bucket);groups.set(k,group);}
 const columns=ids.flatMap(id=>{
  const group=groups.get(id)!;const count=Math.max(1,...Array.from(group.values(),v=>v.length));
  const name=rows.find(s=>(s.curveId??s.series)===id)?.series??id;
  return Array.from({length:count},(_,i)=>({id,i,name:name+(count>1?' / '+(i+1):'')}));
 });
 const inputLabel=input==='x'?d.x.label:last.yAxis==='right'?d.yRight?.label:d.y.label;
 return {headers:[inputLabel||input.toUpperCase(),...columns.map(c=>c.name)],rows:values.map(value=>[value,...columns.map(c=>{const s=groups.get(c.id)?.get(value)?.[c.i];if(!s)return null;const actual=sampleValues(d,s);return actual[input]!==null&&Math.abs(actual[input]!-value)<=Math.max(1e-7,Math.abs(value)*1e-8)?actual[output]:null;})])};
}
export function wideBatchCsv(d:ChartDraft):string|null{
 const matrix=wideBatch(d);return matrix?[matrix.headers.map(csv).join(','),...matrix.rows.map(r=>r.map(formatValue).join(','))].join('\r\n')+'\r\n':null;
}
