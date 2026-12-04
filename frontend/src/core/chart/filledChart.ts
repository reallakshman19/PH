import type { Point } from './manualChart';
import type { Pixels,Plot,RGB } from './rasterChart';
import type { VectorCurve,Segment } from './vectorChart';
const distance=(p:Pixels,x:number,y:number,c:RGB)=>{const i=(y*p.width+x)*4;return Math.hypot(p.data[i]-c[0],p.data[i+1]-c[1],p.data[i+2]-c[2]);};
const colorHex=(c:RGB)=>'#'+c.map(v=>v.toString(16).padStart(2,'0')).join('');
/** Extract a filled area's upper boundary (or lower for negative areas).
 * Do not connect across columns without a matching filled interval. */
export function areaBoundary(p:Pixels,plot:Plot,c:RGB,baseline=plot.bottom):VectorCurve|null{
 const segments:Segment[]=[];let prev:Point|null=null;
 for(let x=Math.max(0,Math.ceil(plot.left*p.width));x<Math.min(p.width,plot.right*p.width);x++){
  let top=Infinity,bottom=-Infinity,count=0;
  for(let y=Math.max(0,Math.ceil(plot.top*p.height));y<Math.min(p.height,plot.bottom*p.height);y++){
   if(distance(p,x,y,c)<=65){top=Math.min(top,y);bottom=Math.max(bottom,y);count++;}
  }
  if(count<3||count/(bottom-top+1)<.8){prev=null;continue;}
  const lo=top/p.height,hi=(bottom+1)/p.height;
  if(Math.min(Math.abs(lo-baseline),Math.abs(hi-baseline))>Math.max(3/p.height,.02)){prev=null;continue;}
  const next={x:(x+.5)/p.width,y:Math.abs(lo-baseline)>Math.abs(hi-baseline)?lo:hi};
  if(prev)segments.push({kind:'line',a:prev,b:next});prev=next;
 }
 return segments.length?{id:'raster-area-'+colorHex(c),color:colorHex(c),source:'raster',segments}:null;
}
export type PieSlice={color:RGB;percentage:number;point:Point};
/** The user marks center and edge of a circular pie. Sample several rings
 * to avoid relying on filled pixel area or assuming the whole crop is a pie.
 * Unrecognized angular samples remain unassigned, never rescaled to 100%. */
export function pieShares(p:Pixels,center:Point,edge:Point,colors:RGB[],samples=1440):{slices:PieSlice[];unassigned:number}{
 const cx=center.x*p.width,cy=center.y*p.height,r=Math.hypot((edge.x-center.x)*p.width,(edge.y-center.y)*p.height);
 if(!Number.isFinite(r)||r<4||!colors.length)return {slices:[],unassigned:100};
 const counts=colors.map(()=>0),first=colors.map(()=>-1);
 for(let i=0;i<samples;i++){
  const angle=i*2*Math.PI/samples,votes=colors.map(()=>0);
  for(const fraction of [.4,.58,.76,.88]){
   const x=Math.floor(cx+r*fraction*Math.cos(angle)),y=Math.floor(cy+r*fraction*Math.sin(angle));
   if(x<0||y<0||x>=p.width||y>=p.height)continue;
   let best=-1,score=70;
   for(let k=0;k<colors.length;k++){const d=distance(p,x,y,colors[k]);if(d<score){score=d;best=k;}}
   if(best>=0)votes[best]++;
  }
  const best=votes.indexOf(Math.max(...votes));
  if(votes[best]>=2&&votes.filter(v=>v===votes[best]).length===1){counts[best]++;if(first[best]<0)first[best]=i;}
 }
 return {slices:colors.flatMap((color,i)=>counts[i]?[{color,percentage:100*counts[i]/samples,point:{x:(cx+r*.6*Math.cos(first[i]*2*Math.PI/samples))/p.width,y:(cy+r*.6*Math.sin(first[i]*2*Math.PI/samples))/p.height}}]:[]),unassigned:100*(samples-counts.reduce((a,b)=>a+b,0))/samples};
}
