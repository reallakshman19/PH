import type { Pixels,Plot,RGB } from './rasterChart';
import type { Point } from './manualChart';
export type DiscreteMark={point:Point;category?:string;kind:'scatter'|'bar'|'stacked';bounds:Plot;basePoint?:Point};
export function detectDiscrete(p:Pixels,plot:Plot,color:RGB,kind:'scatter'|'bar'|'stacked',baseline=plot.bottom):DiscreteMark[]{
 const {width:w,height:h,data}=p;
 const x0=Math.max(0,Math.ceil(plot.left*w)),x1=Math.min(w-1,Math.floor(plot.right*w));
 const y0=Math.max(0,Math.ceil(plot.top*h)),y1=Math.min(h-1,Math.floor(plot.bottom*h));
 if(x1<x0||y1<y0)return [];
 const rw=x1-x0+1,rh=y1-y0+1,mask=new Uint8Array(rw*rh);
 for(let y=0;y<rh;y++)for(let x=0;x<rw;x++){const i=((y+y0)*w+x+x0)*4;mask[y*rw+x]=data[i+3]>32&&Math.hypot(data[i]-color[0],data[i+1]-color[1],data[i+2]-color[2])<=65?1:0;}
 const queue=new Int32Array(mask.length),out:DiscreteMark[]=[];
 for(let i=0;i<mask.length;i++){
  if(!mask[i])continue;mask[i]=0;queue[0]=i;
  let n=1,read=0,minX=rw,maxX=0,minY=rh,maxY=0,sx=0,sy=0;
  while(read<n){
   const v=queue[read++],x=v%rw,y=Math.floor(v/rw);
   minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);sx+=x;sy+=y;
   for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
    if(!dx&&!dy)continue;const xx=x+dx,yy=y+dy;if(xx<0||yy<0||xx>=rw||yy>=rh)continue;
    const j=yy*rw+xx;if(mask[j]){mask[j]=0;queue[n++]=j;}
   }
  }
  const bw=maxX-minX+1,bh=maxY-minY+1,fill=n/(bw*bh);
  const bounds={left:(x0+minX)/w,right:(x0+maxX+1)/w,top:(y0+minY)/h,bottom:(y0+maxY+1)/h};
  if(kind==='scatter'){
   if(n<4||bw>Math.max(24,rw*.06)||bh>Math.max(24,rh*.06)||bw/bh>3||bh/bw>3||fill<.18)continue;
   out.push({point:{x:(x0+sx/n+.5)/w,y:(y0+sy/n+.5)/h},kind,bounds});
  }else{
   if(n<12||bw<3||bh<3||fill<.78||bw>rw*.6||bh<rh*.015)continue;
   const touches=Math.min(Math.abs(bounds.bottom-baseline),Math.abs(bounds.top-baseline))<=Math.max(3/h,.025);
   if(kind==='bar'&&!touches)continue;
   if(kind==='stacked'&&bounds.top<baseline-.025&&bounds.bottom>baseline+.025)continue;
   const top=Math.abs(bounds.top-baseline)>Math.abs(bounds.bottom-baseline);
   const x=(bounds.left+bounds.right)/2;
   out.push({point:{x,y:top?bounds.top:bounds.bottom},kind,bounds,...(kind==='stacked'?{basePoint:{x,y:top?bounds.bottom:bounds.top}}:{})});
  }
 }
 return out.sort((a,b)=>a.point.x-b.point.x||a.point.y-b.point.y);
}
