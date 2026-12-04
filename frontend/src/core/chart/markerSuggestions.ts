import type { Pixels } from './rasterChart';
import type { VectorCurve } from './vectorChart';
import type { Point } from './manualChart';
export type MarkerShape='circle'|'square'|'diamond'|'triangle';
export type MarkerSuggestion={point:Point;kind:'hollow'|'filled';radius:number;shape?:MarkerShape};
type Match={shape:MarkerShape;kind:'hollow'|'filled';score:number};
/** Compare small upright glyph templates after excluding the underlying stroke.
 * Tiny indistinguishable symbols deliberately retain a generic name. */
export function classifyMarkerPatch(dark:(x:number,y:number)=>boolean,cx:number,cy:number,radius:number,dx:number,dy:number):Match|undefined{
 const shapes:MarkerShape[]=['circle','square','diamond','triangle'];
 const results:Match[]=[];
 for(const shape of shapes)for(const kind of ['hollow','filled'] as const){
  let best=0;
  for(let r=Math.max(2,radius-2);r<=radius+1;r++)for(let ox=-1;ox<=1;ox++)for(let oy=-1;oy<=1;oy++){
   let both=0,union=0;
   for(let y=-radius-2;y<=radius+2;y++)for(let x=-radius-2;x<=radius+2;x++){
    if(Math.abs(x*dy-y*dx)<1.5)continue;
    const xx=(x-ox)/r,yy=(y-oy)/r;
    const q=shape==='circle'?Math.hypot(xx,yy):shape==='square'?Math.max(Math.abs(xx),Math.abs(yy)):shape==='diamond'?Math.abs(xx)+Math.abs(yy):Math.max(yy,(-yy+2*Math.abs(xx))/1.7);
    const expected=q<=1&&(kind==='filled'||q>=Math.max(.3,1-1.6/r));
    const seen=dark(cx+x,cy+y);
    if(expected||seen)union++;if(expected&&seen)both++;
   }
   if(union>=5)best=Math.max(best,both/union);
  }
  results.push({shape,kind,score:best});
 }
 results.sort((a,b)=>b.score-a.score);
 return results[0].score>=.65&&results[0].score-results[1].score>=.1?results[0]:undefined;
}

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
  const match=classifyMarkerPatch(dark,x,y,radius,dx,dy);
  out.push({point:{x:x/w,y:y/h},kind:match?.kind??(s.center?'filled':'hollow'),radius,...(match?{shape:match.shape}:{})});
 }
 return out.sort((a,b)=>a.point.x-b.point.x);
}
export function suggestMarkerNames(p:Pixels,curves:VectorCurve[]):Record<string,string>{
 const entries=curves.flatMap(c=>{const marks=markerSuggestions(p,c);if(marks.length<3)return [];
  const hollow=marks.filter(m=>m.kind==='hollow').length,filled=marks.length-hollow;
  const kind=hollow>=Math.ceil(marks.length*.8)?'Hollow':filled>=Math.ceil(marks.length*.8)?'Filled':null;
  const shapes=marks.flatMap(m=>m.shape?[m.shape]:[]);
  const shape=shapes.find(s=>shapes.filter(v=>v===s).length>=Math.max(2,Math.ceil(marks.length*.6)));
  return kind?[[c.id,kind+(shape?' '+shape:'')+' marker candidate · '+(c.name??c.id)] as const]:[];
 });
 return Object.fromEntries(entries);
}
