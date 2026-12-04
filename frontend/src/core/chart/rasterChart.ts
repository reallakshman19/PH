import type { Point } from './manualChart';
import type { VectorCurve } from './vectorChart';
import { associateTracks, tracksToCurves, type TraceOptions } from './curveTracking';
export type Pixels={width:number;height:number;data:Uint8ClampedArray};
export type Plot={left:number;right:number;top:number;bottom:number};
export type RGB=[number,number,number];
const rgb=(p:Pixels,x:number,y:number):RGB=>{const i=(y*p.width+x)*4;return [p.data[i],p.data[i+1],p.data[i+2]];};
const dark=(r:RGB)=>Math.max(...r)<175&&Math.max(...r)-Math.min(...r)<40;
const dist=(a:RGB,b:RGB)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const hex=(a:RGB)=>'#'+a.map(v=>v.toString(16).padStart(2,'0')).join('');
export function pickRgb(p:Pixels,point:Point):RGB{return rgb(p,Math.min(p.width-1,Math.max(0,Math.floor(point.x*p.width))),Math.min(p.height-1,Math.max(0,Math.floor(point.y*p.height))));}
/** Find long neutral horizontal/vertical strokes, coalesce thick lines. */
function longLines(p:Pixels,horizontal:boolean):number[]{
 const outer=horizontal?p.height:p.width,inner=horizontal?p.width:p.height;
 const candidates:{pos:number;score:number}[]=[];
 for(let i=0;i<outer;i++){
  let count=0,first=-1,last=-1;
  for(let j=0;j<inner;j++){if(dark(horizontal?rgb(p,j,i):rgb(p,i,j))){count++;if(first<0)first=j;last=j;}}
  if(count>=inner*.32&&last-first>=inner*.4&&count/(last-first+1)>.68)candidates.push({pos:i,score:count});
 }
 const groups:{pos:number;score:number}[][]=[];
 for(const c of candidates){const g=groups[groups.length-1];if(g&&c.pos-g[g.length-1].pos<=2)g.push(c);else groups.push([c]);}
 return groups.map(g=>g.reduce((s,c)=>s+c.pos*c.score,0)/g.reduce((s,c)=>s+c.score,0));
}
export function detectPlot(p:Pixels):Plot|null{
 const rows=longLines(p,true),cols=longLines(p,false);
 if(!rows.length||!cols.length)return null;
 const bottom=rows[rows.length-1]/(p.height-1),left=cols[0]/(p.width-1);
 const top=rows.length>1?rows[0]/(p.height-1):0;
 const right=cols.length>1?cols[cols.length-1]/(p.width-1):1;
 return right-left>.15&&bottom-top>.15?{left,right,top,bottom}:null;
}
export function detectColors(p:Pixels,plot:Plot):RGB[]{
 const bins=new Map<string,{n:number;sum:RGB}>();
 let neutral=0,total=0;
 const stride=Math.max(1,Math.floor(Math.sqrt(p.width*p.height/220000)));
 for(let y=Math.ceil(plot.top*p.height);y<Math.min(p.height,plot.bottom*p.height);y+=stride)for(let x=Math.ceil(plot.left*p.width);x<Math.min(p.width,plot.right*p.width);x+=stride){
  const c=rgb(p,x,y),hi=Math.max(...c),lo=Math.min(...c);
  total++;if(dark(c))neutral++;
  if(hi-lo<45||lo>200)continue;
  const k=c.map(v=>Math.floor(v/32)).join(',');
  const bin=bins.get(k)??{n:0,sum:[0,0,0]};bin.n++;for(let i=0;i<3;i++)bin.sum[i]+=c[i];bins.set(k,bin);
 }
 const out:RGB[]=[];
 for(const b of [...bins.values()].sort((a,b)=>b.n-a.n)){
  if(b.n<5)break;
  const c=b.sum.map(v=>Math.round(v/b.n)) as RGB;
  if(out.every(other=>dist(c,other)>85))out.push(c);
  if(out.length>=8)break;
 }
 // A colored markup, highlight or legend must not suppress black engineering
 // strokes. Keep a neutral candidate alongside chromatic candidates.
 return neutral>=Math.max(5,total*.001)?[[0,0,0],...out.slice(0,7)]:out.length?out:[[0,0,0]];
}
/** Extract weighted vertical stroke centers and connect adjacent columns only.
 * Mutual-nearest association avoids inventing links at ambiguous crossings.
 * For monochrome, suppress long axis/grid strokes, not colored curves. */
export function traceColorTracks(p:Pixels,plot:Plot,color:RGB,tolerance=75,options:TraceOptions={}):VectorCurve[]{
 const w=p.width,h=p.height,mono=Math.max(...color)-Math.min(...color)<30;
 const rows=mono?longLines(p,true):[],cols=mono?longLines(p,false):[];
 const blockedRows=new Set(rows.flatMap(r=>[-2,-1,0,1,2].map(i=>Math.round(r)+i)));
 const blockedCols=new Set(cols.flatMap(c=>[-2,-1,0,1,2].map(i=>Math.round(c)+i)));
 const minX=Math.max(0,Math.ceil(plot.left*(w-1))),maxX=Math.min(w-1,Math.floor(plot.right*(w-1)));
 const minY=Math.max(0,Math.ceil(plot.top*(h-1))),maxY=Math.min(h-1,Math.floor(plot.bottom*(h-1)));
 const columns:Point[][]=[];
 for(let x=minX;x<=maxX;x++){
  const points:Point[]=[];let total=0,sum=0,start=-1;
  const flush=()=>{if(total&&start>=0)points.push({x:(x+.5)/w,y:(sum/total+.5)/h});total=0;sum=0;start=-1;};
  if(!blockedCols.has(x))for(let y=minY;y<=maxY;y++){
   const c=rgb(p,x,y),d=dist(c,color),i=(y*w+x)*4;
   if(!blockedRows.has(y)&&p.data[i+3]>32&&(mono?dark(c):d<=tolerance)){
    const weight=mono?Math.max(1,255-Math.max(...c)):Math.max(1,tolerance-d);total+=weight;sum+=y*weight;if(start<0)start=y;
   }else flush();
  }
  flush();
  columns.push(points);
 }
 return tracksToCurves(associateTracks(columns,w,h,options),hex(color));
}
/** Compatibility: combined disconnected segments for older callers. */
export function traceColor(p:Pixels,plot:Plot,color:RGB,tolerance=75):VectorCurve|null{
 const traces=traceColorTracks(p,plot,color,tolerance);
 return traces.length?{id:'raster-'+hex(color),color:hex(color),segments:traces.flatMap(t=>t.segments),source:'raster'}:null;
}
