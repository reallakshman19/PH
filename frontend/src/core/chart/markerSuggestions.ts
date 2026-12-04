import type { Pixels } from './rasterChart';
import type { VectorCurve } from './vectorChart';
import type { Point } from './manualChart';
export type MarkerSuggestion={point:Point;kind:'hollow'|'filled';radius:number};
/** Propose symbols by excess stroke width along a fitted line. Reject isolated
 * grid crossings using a local axial-run test. No shape name is inferred
 * from tiny or ambiguous glyphs. */
export function markerSuggestions(p:Pixels,curve:VectorCurve):MarkerSuggestion[]{
 const {width:w,height:h,data}=p;
 const first=curve.segments[0],last=curve.segments.at(-1);
 if(!first||!last||first.kind!=='line'||last.kind!=='line')return [];
 const ax=first.a.x*w,ay=first.a.y*h,bx=last.b.x*w,by=last.b.y*h,len=Math.hypot(bx-ax,by-ay);
 if(len<24)return [];
 const dx=(bx-ax)/len,dy=(by-ay)/len;
 const dark=(x:number,y:number)=>{x=Math.round(x);y=Math.round(y);if(x<0||y<0||x>=w||y>=h)return false;const i=(y*w+x)*4;return Math.max(data[i],data[i+1],data[i+2])<175&&Math.max(data[i],data[i+1],data[i+2])-Math.min(data[i],data[i+1],data[i+2])<40;};
 const radius=Math.max(3,Math.min(12,Math.round(Math.min(w,h)*.018)));
 const scores:{t:number;n:number;center:boolean}[]=[];
 for(let t=radius*2;t<len-radius*2;t++){
  const x=ax+t*dx,y=ay+t*dy;
  let horizontal=0,vertical=0;
  for(let k=-radius*3;k<=radius*3;k++){if(dark(x+k,y))horizontal++;if(dark(x,y+k))vertical++;}
  if(horizontal>radius*4||vertical>radius*4)continue;
  let n=0;
  for(let i=-radius;i<=radius;i++)for(let j=-radius;j<=radius;j++)if(i*i+j*j<=radius*radius&&Math.abs(j)>1.4&&dark(x+i*dx-j*dy,y+i*dy+j*dx))n++;
  if(n>=radius*2)scores.push({t,n,center:dark(x,y)});
 }
 const out:MarkerSuggestion[]=[];
 for(const s of scores.sort((a,b)=>b.n-a.n)){
  const x=ax+s.t*dx,y=ay+s.t*dy;
  if(out.some(v=>Math.hypot(v.point.x*w-x,v.point.y*h-y)<radius*3))continue;
  out.push({point:{x:x/w,y:y/h},kind:s.center?'filled':'hollow',radius});
 }
 return out.sort((a,b)=>a.point.x-b.point.x);
}
export function suggestMarkerNames(p:Pixels,curves:VectorCurve[]):Record<string,string>{
 const entries=curves.flatMap(c=>{const marks=markerSuggestions(p,c);if(marks.length<3)return [];
  const hollow=marks.filter(m=>m.kind==='hollow').length,filled=marks.length-hollow;
  const kind=hollow>=Math.ceil(marks.length*.8)?'Hollow':filled>=Math.ceil(marks.length*.8)?'Filled':null;
  return kind?[[c.id,kind+' marker candidate · '+(c.name??c.id)] as const]:[];
 });
 return Object.fromEntries(entries);
}
