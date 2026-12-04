import type { Pixels,Plot } from './rasterChart';
import type { VectorCurve,Segment } from './vectorChart';
/** Optional global straight-line reconstruction, not a generic curve smoother.
 * Long near-horizontal/vertical runs are rejected before diagonal voting.
 * A line is retained only over its observed span, with short estimated
 * extensions to a plot boundary when support ends at the grid mask. */
export function reconstructStraightLines(p:Pixels,plot:Plot):VectorCurve[]{
 const scale=Math.min(1,900/Math.max(p.width,p.height));
 const w=Math.max(1,Math.round(p.width*scale)),h=Math.max(1,Math.round(p.height*scale));
 const left=Math.max(0,Math.ceil(plot.left*(w-1))),right=Math.min(w-1,Math.floor(plot.right*(w-1))),top=Math.max(0,Math.ceil(plot.top*(h-1))),bottom=Math.min(h-1,Math.floor(plot.bottom*(h-1)));
 if(right-left<20||bottom-top<20)return [];
 const dark=new Uint8Array(w*h);
 for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
  const i=(Math.min(p.height-1,Math.floor((y+.5)*p.height/h))*p.width+Math.min(p.width-1,Math.floor((x+.5)*p.width/w)))*4;
  const r=p.data[i],g=p.data[i+1],b=p.data[i+2];if(p.data[i+3]>32&&Math.max(r,g,b)<175&&Math.max(r,g,b)-Math.min(r,g,b)<40)dark[y*w+x]=1;
 }
 const has=(x:number,y:number)=>x>=left&&x<=right&&y>=top&&y<=bottom&&dark[y*w+x]!==0;
 let pixels:{x:number;y:number}[]=[];
 for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++)if(has(x,y)){
  let horizontal=0,vertical=0;
  for(let d=-9;d<=9;d++){
   if(has(x+d,y-1)||has(x+d,y)||has(x+d,y+1))horizontal++;
   if(has(x-1,y+d)||has(x,y+d)||has(x+1,y+d))vertical++;
  }
  if(horizontal<15&&vertical<15)pixels.push({x,y});
 }
 const result:VectorCurve[]=[],offset=3*w+h+5,acc=new Int32Array(2*offset+1),minSpan=Math.max(24,(right-left)*.16);
 for(let attempt=0;attempt<24&&pixels.length>=24;attempt++){
  let score=0,slope=0,intercept=0;
  for(let si=-150;si<=150;si++){
   if(Math.abs(si)<6)continue;
   const m=si*.02;acc.fill(0);
   for(const q of pixels)acc[Math.round(q.y-m*(q.x-left))+offset]++;
   for(let k=1;k<acc.length-1;k++){const n=acc[k-1]+acc[k]+acc[k+1];if(n>score){score=n;slope=m;intercept=k-offset;}}
  }
  if(score<24)break;
  const byX=new Map<number,number[]>(),remaining:typeof pixels=[];
  for(const q of pixels){if(Math.abs(q.y-slope*(q.x-left)-intercept)<=2.5){const a=byX.get(q.x)??[];a.push(q.y);byX.set(q.x,a);}else remaining.push(q);}
  pixels=remaining;
  const points=[...byX].sort((a,b)=>a[0]-b[0]).map(([x,ys])=>{ys.sort((a,b)=>a-b);return {x,y:(ys[Math.floor((ys.length-1)/2)]+ys[Math.floor(ys.length/2)])/2};});
  if(points.length<3)continue;
  // Split on large unsupported gaps; never merge collinear disjoint series.
  const groups:typeof points[]=[];
  for(const q of points){const g=groups.at(-1);if(!g||q.x-g[g.length-1].x>Math.max(9,(right-left)*.035))groups.push([q]);else g.push(q);}
  for(const g of groups){
   const lo=g[0].x,hi=g[g.length-1].x,span=hi-lo;if(span<minSpan||g.length/(span+1)<.62)continue;
   const mx=g.reduce((a,q)=>a+q.x,0)/g.length,my=g.reduce((a,q)=>a+q.y,0)/g.length;
   const denom=g.reduce((a,q)=>a+(q.x-mx)**2,0);if(!denom)continue;
   const m=g.reduce((a,q)=>a+(q.x-mx)*(q.y-my),0)/denom,c=my-m*mx;
   const rms=Math.sqrt(g.reduce((a,q)=>a+(q.y-m*q.x-c)**2,0)/g.length);
   if(rms>1.65||Math.abs(m)<.12)continue;
   const at=(x:number)=>({x:x/w,y:(m*x+c)/h});
   const segments:Segment[]=[{kind:'line',a:at(lo),b:at(hi),estimated:true}];
   const yBounds=[(top-c)/m,(bottom-c)/m].sort((a,b)=>a-b),clipL=Math.max(left-1,yBounds[0]),clipR=Math.min(right+1,yBounds[1]);
   const extension=Math.max(4,Math.min(8,(right-left)*.022));
   if(clipL<lo&&lo-clipL<=extension)segments.unshift({kind:'line',a:at(clipL),b:at(lo),estimated:true});
   if(clipR>hi&&clipR-hi<=extension)segments.push({kind:'line',a:at(hi),b:at(clipR),estimated:true});
   result.push({id:'raster-straight-'+(result.length+1),color:'#000000',name:'Straight line '+(result.length+1),source:'raster',segments});
  }
 }
 // Suppress parallel duplicate fits to the two sides of a thick raster stroke.
 // Only merge when their observed spans overlap substantially and the
 // perpendicular separation stays within the effective stroke width.
 const extent=(c:VectorCurve)=>{const a=c.segments[0].a,b=c.segments[c.segments.length-1].b;return {a,b,span:b.x-a.x};};
 const unique:VectorCurve[]=[];
 for(const c of [...result].sort((a,b)=>extent(b).span-extent(a).span)){
  const e=extent(c);
  const duplicate=unique.some(other=>{
   const f=extent(other),lo=Math.max(e.a.x,f.a.x),hi=Math.min(e.b.x,f.b.x);
   if(hi-lo<.7*Math.min(e.span,f.span)||e.span<=0||f.span<=0)return false;
   const ey=(x:number)=>e.a.y+(e.b.y-e.a.y)*(x-e.a.x)/e.span;
   const fy=(x:number)=>f.a.y+(f.b.y-f.a.y)*(x-f.a.x)/f.span;
   const slope=(f.b.y-f.a.y)*h/(f.span*w);
   const distance=Math.max(Math.abs(ey(lo)-fy(lo)),Math.abs(ey(hi)-fy(hi)))*h/Math.hypot(1,slope);
   return distance<=Math.max(1.5,w/300);
  });
  if(!duplicate)unique.push(c);
 }
 // Sort on a shared X coordinate, not the clipped starting Y of each line.
 return unique.sort((a,b)=>{const y=(c:VectorCurve)=>{const e=extent(c);return e.a.y+(e.b.y-e.a.y)*(plot.left-e.a.x)/e.span;};return y(a)-y(b);});
}
