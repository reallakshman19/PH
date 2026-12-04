import type { Pixels,Plot } from './rasterChart';
export type TickCrop={axis:'x'|'y';position:number;x:number;y:number;width:number;height:number;labelX:number;labelY:number};
const clamp=(n:number,max:number)=>Math.max(0,Math.min(max,n));
/** Use near-axis grid support, not whole-image row counts: mild skew can
 * erase long-line detections even while ticks remain visible at the axis. */
export function gridTickCrops(p:Pixels,plot:Plot,axes:readonly ('x'|'y')[]=['x','y']):TickCrop[]{
 const {width:w,height:h,data}=p,L=plot.left*w,R=plot.right*w,T=plot.top*h,B=plot.bottom*h,pw=R-L,ph=B-T;
 if(pw<20||ph<20)return [];
 const dark=(x:number,y:number)=>{const i=(y*w+x)*4,r=data[i],g=data[i+1],b=data[i+2];return Math.max(r,g,b)<175&&Math.max(r,g,b)-Math.min(r,g,b)<40;};
 const result:TickCrop[]=[];
 for(const axis of axes){
  const isX=axis==='x',lo=isX?L:T,hi=isX?R:B,span=hi-lo,limit=isX?w:h;
  const bandStart=clamp(Math.round(isX?B-ph*.19:L+Math.max(2,pw*.012)),isX?h:w);
  const bandEnd=clamp(Math.round(isX?B-Math.max(2,ph*.025):L+pw*.19),isX?h:w);
  if(bandEnd-bandStart<5)continue;
  const groups:{position:number;score:number}[][]=[];
  for(let i=Math.max(0,Math.floor(lo-Math.max(3,span*.008)));i<=Math.min(limit-1,Math.floor(hi+Math.max(3,span*.008)));i++){
   let n=0;for(let j=bandStart;j<bandEnd;j++)if(isX?dark(i,j):dark(j,i))n++;
   const score=n/(bandEnd-bandStart);if(score<.65)continue;
   let group=groups.at(-1);if(!group||i-group[group.length-1].position>Math.max(2,Math.round(span*.006))){group=[];groups.push(group);}
   group.push({position:i,score});
  }
  const positions=groups.map(g=>g.reduce((s,v)=>s+v.position*v.score,0)/g.reduce((s,v)=>s+v.score,0));
  if(positions.length<2)continue;
  // Read a distributed subset for dense grids, retaining spacing from all lines.
  const stride=Math.max(1,Math.ceil(positions.length/16));
  for(const [i,v] of positions.entries()){
   if(i%stride&&i!==positions.length-1)continue;
   const spacing=Math.min(i? v-positions[i-1]:Infinity,i+1<positions.length?positions[i+1]-v:Infinity);
   if(!Number.isFinite(spacing)||spacing<4)continue;
   const x0=clamp(Math.round(isX?v-spacing*.19:L-pw*.065),w);
   const x1=clamp(Math.round(isX?v+spacing*.19:L-Math.max(1,pw*.004)),w);
   const y0=clamp(Math.round(isX?B+Math.max(1,ph*.006):v-spacing*.19),h);
   const y1=clamp(Math.round(isX?B+ph*.075:v+spacing*.19),h);
   if(x1-x0<4||y1-y0<4)continue;
   result.push({axis,position:v/limit,x:x0,y:y0,width:x1-x0,height:y1-y0,labelX:isX?v/w:(x0+x1)/(2*w),labelY:isX?(y0+y1)/(2*h):v/h});
  }
 }
 return result;
}
