export interface RuleFrameLine {x1:number;y1:number;x2:number;y2:number}
export interface RuleFrame {region:{x:number;y:number;width:number;height:number};lines:RuleFrameLine[]}
type Raster={width:number;height:number;pixels:Uint8Array|Uint8ClampedArray;channels?:number;threshold?:number};
type Axis={lo:number;hi:number;at:number};
function axes(counts:Int32Array,span:number):Axis[]{
 const result:Axis[]=[];
 for(let i=0;i<counts.length;){
  if(counts[i]<span*.5){i++;continue;}
  const lo=i;let sum=0,weight=0;
  while(i<counts.length&&counts[i]>=span*.5){sum+=i*counts[i];weight+=counts[i++];}
  result.push({lo,hi:i-1,at:sum/weight+.5});
 }
 return result;
}
/** Connected printed ink establishes a local frame before any logical axes are
 * proposed. Project only this component, then measure every cell edge in its
 * observed narrow band. Missing dividers are preserved; uncertain edges do
 * not create a new topology. Pixel data is never edited. */
export function connectedRuleFrames(raster:Raster,maxPixels:number):RuleFrame[]{
 const {width:w,height:h,pixels:p}=raster,ch=raster.channels??1,n=w*h;
 if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<2||h<2||n>maxPixels||![1,4].includes(ch)||p.length!==n*ch)return [];
 const threshold=raster.threshold??150,mask=new Uint8Array(n),queue=new Int32Array(n),frames:RuleFrame[]=[];
 for(let i=0;i<n;i++){const j=i*ch;mask[i]=Number(ch===1?p[j]<threshold:p[j+3]>100&&(.299*p[j]+.587*p[j+1]+.114*p[j+2])<threshold);}
 for(let seed=0;seed<n;seed++){
  if(mask[seed]!==1)continue;
  let read=0,write=1,x0=w,x1=0,y0=h,y1=0;queue[0]=seed;mask[seed]=2;
  while(read<write){
   const q=queue[read++],x=q%w,y=Math.floor(q/w);x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
   for(let yy=Math.max(0,y-1);yy<=Math.min(h-1,y+1);yy++)for(let xx=Math.max(0,x-1);xx<=Math.min(w-1,x+1);xx++){
    const k=yy*w+xx;if(mask[k]===1){mask[k]=2;queue[write++]=k;}
   }
  }
  const bw=x1-x0+1,bh=y1-y0+1;
  if(bw<12||bh<12||write/(bw*bh)>.55||write<2*(bw+bh)-4)continue;
  const rows=new Int32Array(bh),cols=new Int32Array(bw);
  for(let i=0;i<write;i++){const q=queue[i];rows[Math.floor(q/w)-y0]++;cols[q%w-x0]++;}
  const ys=axes(rows,bw),xs=axes(cols,bh);
  const valid=(a:Axis[],span:number)=>a.length>=3&&a[0].lo<=Math.max(2,span*.025)&&a.at(-1)!.hi>=span-1-Math.max(2,span*.025)&&a.every((v,i)=>v.hi-v.lo+1<=Math.max(8,span*.04)&&(!i||v.lo-a[i-1].hi>=3));
  if(!valid(xs,bw)||!valid(ys,bh)||(xs.length-1)*(ys.length-1)>2500)continue;
  // Mark the current component only; unrelated letters in its bounding box
  // cannot provide missing-edge evidence. The mask is private scratch space.
  for(let i=0;i<write;i++)mask[queue[i]]=3;
  let uncertain=false;const lines:RuleFrameLine[]=[];
  for(const horizontal of [true,false]){
   const across=horizontal?ys:xs,along=horizontal?xs:ys;
   for(const [ai,a] of across.entries()){
    let begin:number|undefined,end:number|undefined;
    const flush=()=>{if(begin!==undefined&&end!==undefined){const at=a.at+(horizontal?y0:x0),lo=begin+(horizontal?x0:y0),hi=end+(horizontal?x0:y0);lines.push(horizontal?{x1:lo,y1:at,x2:hi,y2:at}:{x1:at,y1:lo,x2:at,y2:hi});}begin=end=undefined;};
    for(let j=0;j<along.length-1;j++){
     const lo=along[j],hi=along[j+1],start=Math.ceil(lo.at),stop=Math.floor(hi.at);let hits=0,total=0;
     for(let t=start;t<=stop;t++){
      total++;let ink=false;
      for(let z=Math.max(0,a.lo-1);z<=Math.min((horizontal?bh:bw)-1,a.hi+1);z++)if(mask[horizontal?(y0+z)*w+x0+t:(y0+t)*w+x0+z]===3){ink=true;break;}
      if(ink)hits++;
     }
     const ratio=hits/Math.max(1,total),outer=ai===0||ai===across.length-1;
     if(ratio>=(outer ? .75 : .65)){if(begin===undefined)begin=lo.at;end=hi.at;}
     else {flush();if(outer||ratio>.15)uncertain=true;}
    }
    flush();
   }
  }
  for(let i=0;i<write;i++)mask[queue[i]]=2;
  if(uncertain||lines.length<6)continue;
  frames.push({region:{x:x0+xs[0].at,y:y0+ys[0].at,width:xs.at(-1)!.at-xs[0].at,height:ys.at(-1)!.at-ys[0].at},lines});
 }
 return frames;
}

/** Keep established grids unless a separately witnessed enclosing physical
 * frame recovers a missing portion. Never publish overlapping duplicate grids. */
export function reconcileConnectedRuleFrames(existing:readonly RuleFrame[],connected:readonly RuleFrame[],tolerance:number){
 const components=[...existing];let recovered=0;
 const area=(r:RuleFrame['region'])=>r.width*r.height;
 const overlap=(a:RuleFrame['region'],b:RuleFrame['region'])=>Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
 const contains=(a:RuleFrame['region'],b:RuleFrame['region'])=>a.x<=b.x+tolerance&&a.y<=b.y+tolerance&&a.x+a.width>=b.x+b.width-tolerance&&a.y+a.height>=b.y+b.height-tolerance;
 for(const candidate of connected){
  const conflicts=components.filter(c=>overlap(c.region,candidate.region)>tolerance*tolerance);
  if(conflicts.length&&(!conflicts.every(c=>contains(candidate.region,c.region))||area(candidate.region)<=1.05*conflicts.reduce((n,c)=>n+area(c.region),0)))continue;
  for(const c of conflicts)components.splice(components.indexOf(c),1);
  components.push(candidate);recovered++;
 }
 return {components:components.sort((a,b)=>a.region.y-b.region.y||a.region.x-b.region.x),recovered};
}
