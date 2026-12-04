import { recoverPoint, type Axis, type ChartDraft, type Point } from './manualChart';

export type Segment = { kind:'line'; a:Point; b:Point; estimated?:boolean } | { kind:'cubic'; a:Point; b:Point; c:Point; d:Point };
export type VectorCurve = { id:string; color:string; segments:Segment[]; dash?:number[]; source?:'vector'|'raster'; name?:string; gaps?:number; duplicateOf?:string };
export type Hit = { point:Point; coincident:boolean; estimated?:boolean };
const mix=(a:Point,b:Point,t:number):Point=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
export function evaluate(s:Segment,t:number):Point {
 if(s.kind==='line')return mix(s.a,s.b,t);
 const a=mix(s.a,s.b,t),b=mix(s.b,s.c,t),c=mix(s.c,s.d,t);
 return mix(mix(a,b,t),mix(b,c,t),t);
}
export function controlPoints(s:Segment):Point[]{return s.kind==='line'?[s.a,s.b]:[s.a,s.b,s.c,s.d];}
export function curveSvg(curve:VectorCurve):string {
 const p=(v:Point)=>`${1000*v.x} ${1000*v.y}`;
 return curve.segments.map(s=>s.kind==='line'?`M ${p(s.a)} L ${p(s.b)}`:`M ${p(s.a)} C ${p(s.b)} ${p(s.c)} ${p(s.d)}`).join(' ');
}
/** Find every distinct root in [0,1] by splitting the polynomial at derivative
 * roots. This detects tangent roots as well as sign-changing crossings. */
export function unitRoots(coefficients:number[]):number[] {
 const scale=Math.max(...coefficients.map(Math.abs));
 if(!Number.isFinite(scale)||scale===0)return [];
 const c=coefficients.map(v=>v/scale);
 while(c.length>1&&Math.abs(c[c.length-1])<1e-14)c.pop();
 if(c.length===1)return [];
 if(c.length===2){const t=-c[0]/c[1];return t>=-1e-12&&t<=1+1e-12?[Math.max(0,Math.min(1,t))]:[];}
 const f=(t:number)=>c.reduceRight((a,v)=>a*t+v,0);
 const knots=[0,...unitRoots(c.slice(1).map((v,i)=>v*(i+1))).filter(t=>t>0&&t<1),1].sort((a,b)=>a-b);
 const out:number[]=[];
 for(const k of knots)if(Math.abs(f(k))<=1e-12)out.push(k);
 for(let i=1;i<knots.length;i++){
  let lo=knots[i-1],hi=knots[i],fl=f(lo),fh=f(hi);
  if(Math.abs(fl)<=1e-12||Math.abs(fh)<=1e-12||Math.sign(fl)===Math.sign(fh))continue;
  for(let j=0;j<64;j++){const m=(lo+hi)/2,fm=f(m);if(Math.sign(fm)===Math.sign(fl)){lo=m;fl=fm;}else{hi=m;fh=fm;}if(hi-lo<1e-13)break;}
  out.push((lo+hi)/2);
 }
 return out.sort((a,b)=>a-b).filter((t,i,a)=>i===0||Math.abs(t-a[i-1])>1e-8);
}
function fraction(axis:Axis,value:number):number|null{
 const [a,b]=axis.anchors;
 if(!a||!b||!a.value.trim()||!b.value.trim()||!Number.isFinite(value))return null;
 const multiplier=axis.multiplier??1;
 if(!Number.isFinite(multiplier)||multiplier<=0)return null;
 value/=multiplier;
 const l=Number(a.value),h=Number(b.value);
 if(!Number.isFinite(l)||!Number.isFinite(h)||l===h)return null;
 if(axis.scale==='log'&&(l<=0||h<=0||value<=0))return null;
 const t=axis.scale==='log'?(Math.log(value)-Math.log(l))/(Math.log(h)-Math.log(l)):(value-l)/(h-l);
 return Number.isFinite(t)?t:null;
}
/** Affine coordinate projection, identical to manual calibration. Intersect
 * in graphical space; log transforms are applied only to the axis value. */
export function projection(d:ChartDraft,axis:'x'|'y',value:number):((p:Point)=>number)|null{
 const [a,b]=d.x.anchors,[c,e]=d.y.anchors;
 const t=fraction(d[axis],value);
 if(!a||!b||!c||!e||t===null)return null;
 const ux=b.point.x-a.point.x,uy=b.point.y-a.point.y,vx=e.point.x-c.point.x,vy=e.point.y-c.point.y;
 const det=ux*vy-uy*vx,norm=Math.hypot(ux,uy)*Math.hypot(vx,vy);
 if(!norm||Math.abs(det)/norm<1e-6)return null;
 return axis==='x'?p=>((p.x-a.point.x)*vy-(p.y-a.point.y)*vx)/det-t:p=>(ux*(p.y-c.point.y)-uy*(p.x-c.point.x))/det-t;
}
export function intersectCurve(curve:VectorCurve,d:ChartDraft,axis:'x'|'y',value:number):Hit[]{
 const project=projection(d,axis,value);
 if(!project)return [];
 const hits:Hit[]=[];
 for(const s of curve.segments){
  const v=controlPoints(s).map(project);
  if(v.some(x=>!Number.isFinite(x))||Math.min(...v)>1e-11||Math.max(...v)<-1e-11)continue;
  const coincident=v.every(x=>Math.abs(x)<1e-11);
  const coeff=v.length===2?[v[0],v[1]-v[0]]:[v[0],3*(v[1]-v[0]),3*(v[0]-2*v[1]+v[2]),-v[0]+3*v[1]-3*v[2]+v[3]];
  for(const t of coincident?[0,1]:unitRoots(coeff)){
   const point=evaluate(s,t);
   if(point.x< -1e-8||point.x>1+1e-8||point.y< -1e-8||point.y>1+1e-8)continue;
   const prior=hits.find(h=>Math.hypot(h.point.x-point.x,h.point.y-point.y)<1e-8);
   if(prior){prior.coincident ||= coincident;prior.estimated = Boolean(prior.estimated && s.kind==='line' && s.estimated);}else hits.push({point,coincident,estimated:s.kind==='line'&&s.estimated});
  }
 }
 return hits.sort((a,b)=>{const other=axis==='x'?'y':'x';return (recoverPoint(d,a.point)[other]??0)-(recoverPoint(d,b.point)[other]??0);});
}
export function intervalValues(start:number,end:number,step:number,max=5000):number[]|null{
 if(![start,end,step].every(Number.isFinite)||step<=0||end<start)return null;
 const count=Math.floor((end-start)/step+1e-10)+1;
 if(!Number.isFinite(count)||count>max)return null;
 return Array.from({length:count},(_,i)=>start+i*step);
}
