export type EdgeSample=readonly [number,number,number];
export interface ScanBoundaryMap {kind:'boundary-strips-v1'; horizontal:EdgeSample[]; vertical:EdgeSample[]; targetX:readonly [number,number];targetY:readonly [number,number]}
const median=(a:number[])=>a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)];
function at(samples:readonly EdgeSample[],v:number):readonly [number,number]{
 let low=0,high=samples.length-1;
 if(v<=samples[0][0])return [samples[0][1],samples[0][2]];
 if(v>=samples[high][0])return [samples[high][1],samples[high][2]];
 while(high-low>1){const mid=(low+high)>>1;if(samples[mid][0]<v)low=mid;else high=mid;}
 const a=samples[low],b=samples[high],t=(v-a[0])/(b[0]-a[0]);return [a[1]+t*(b[1]-a[1]),a[2]+t*(b[2]-a[2])];
}
function transfer(v:number,a:readonly [number,number],b:readonly [number,number]){
 if(v<=a[0])return v*b[0]/a[0];if(v>=a[1])return b[1]+(v-a[1])*(1-b[1])/(1-a[1]);return b[0]+(v-a[0])*(b[1]-b[0])/(a[1]-a[0]);
}
/** Inverse sampling map (corrected frame -> original frame), normalized coordinates. */
export function scanToSource(m:ScanBoundaryMap,x:number,y:number):[number,number]{
 const sy=transfer(y,m.targetY,at(m.vertical,x));return [m.horizontal.length?transfer(x,m.targetX,at(m.horizontal,sy)):x,sy];
}
/** Exact inverse of the two monotone strip transformations. */
export function sourceToScan(m:ScanBoundaryMap,x:number,y:number):[number,number]{
 const sx=m.horizontal.length?transfer(x,at(m.horizontal,y),m.targetX):x;return [sx,transfer(y,at(m.vertical,sx),m.targetY)];
}
export function cloneScanBoundaryMap(value:unknown):ScanBoundaryMap|undefined{
 if(!value||typeof value!=='object')return;const m=value as ScanBoundaryMap;
 const pair=(a:unknown):a is [number,number]=>Array.isArray(a)&&a.length===2&&a.every(Number.isFinite)&&a[0]>0&&a[1]<1&&a[1]-a[0]>.6;
 const samples=(a:unknown):a is EdgeSample[]=>Array.isArray(a)&&a.length>=9&&a.length<=65&&a.every((s,i)=>Array.isArray(s)&&s.length===3&&s.every(Number.isFinite)&&s[0]>=0&&s[0]<=1&&(!i||s[0]>a[i-1][0])&&pair(s.slice(1)));
 if(m.kind!=='boundary-strips-v1'||!pair(m.targetX)||!pair(m.targetY)||(!Array.isArray(m.horizontal)||(m.horizontal.length!==0&&!samples(m.horizontal)))||!samples(m.vertical))return;
 return {kind:m.kind,horizontal:m.horizontal.map(s=>[s[0],s[1],s[2]]),vertical:m.vertical.map(s=>[s[0],s[1],s[2]]),targetX:[...m.targetX],targetY:[...m.targetY]};
}
/** Recover a distinct bright sheet against its darker surroundings. No
 * reference image, text, or assumed page aspect is used. The entire frame
 * remains mapped, including the margin outside the paper. */
export function estimateScanBoundaryMap(gray:Uint8Array,w:number,h:number):ScanBoundaryMap|undefined{
 if(!Number.isInteger(w)||!Number.isInteger(h)||w<100||h<100||gray.length!==w*h)return;
 const outer:number[]=[],inner:number[]=[];
 for(let j=0;j<16;j++)for(let i=0;i<16;i++){
  const x=(i+.5)/16,y=(j+.5)/16,p=gray[Math.floor(y*h)*w+Math.floor(x*w)];
  if((i===0||i===15)&&(j===0||j===15))outer.push(gray[Math.floor((j===0?.005:.995)*h)*w+Math.floor((i===0?.005:.995)*w)]);
  if(i>=4&&i<=11&&j>=4&&j<=11)inner.push(p);
 }
 const background=median(outer),paper=median(inner);if(paper-background<45)return;
 const threshold=background+(paper-background)*.5;
 function edges(horizontal:boolean,read:(x:number,y:number)=>number):EdgeSample[]|undefined{
  const n=horizontal?w:h,span=horizontal?h:w,run=Math.max(3,Math.round(n*.008)),out:EdgeSample[]=[];
  for(let k=0;k<33;k++){
   const t=.08+.84*k/32,pos=Math.round(t*(span-1));
   const bright=(i:number)=>{let count=0;for(let d=-2;d<=2;d++){const q=Math.max(0,Math.min(span-1,pos+d));if((horizontal?read(i,q):read(q,i))>=threshold)count++;}return count>=3;};
   let a=-1,b=-1,c=0;
   for(let i=0;i<n;i++){c=bright(i)?c+1:0;if(c>=run){a=i-run+1;break;}}
   c=0;for(let i=n-1;i>=0;i--){c=bright(i)?c+1:0;if(c>=run){b=i+run;break;}}
   if(a<2||b>n-2||b-a<n*.60||a>n*.22||b<n*.78)return;
   out.push([t,a/n,b/n]);
  }
  if(out.some((s,i)=>i>0&&(Math.abs(s[1]-out[i-1][1])>.045||Math.abs(s[2]-out[i-1][2])>.045)))return;
  return out;
 }
 const read=(x:number,y:number)=>gray[Math.max(0,Math.min(h-1,y))*w+Math.max(0,Math.min(w-1,x))];
 const horizontal=edges(true,read)??[];
 const targetX:[number,number]=horizontal.length?[median(horizontal.map(s=>s[1])),median(horizontal.map(s=>s[2]))]:[.08,.92];
 const vertical=edges(false,(x,y)=>read(horizontal.length?Math.round(transfer(x/w,targetX,at(horizontal,y/h))*w):x,y));if(!vertical)return;
 const targetY:[number,number]=[median(vertical.map(s=>s[1])),median(vertical.map(s=>s[2]))];
 const variation=Math.max(...horizontal.map(s=>Math.max(Math.abs(s[1]-targetX[0]),Math.abs(s[2]-targetX[1]))),...vertical.map(s=>Math.max(Math.abs(s[1]-targetY[0]),Math.abs(s[2]-targetY[1]))));
 if(variation<.003)return;
 if(!horizontal.length){const curvature=Math.max(...vertical.slice(1,-1).map((s,i)=>Math.abs(s[1]-(vertical[i][1]+vertical[i+2][1])/2)));if(curvature<1/h)return;}
 return cloneScanBoundaryMap({kind:'boundary-strips-v1',horizontal,vertical,targetX,targetY});
}
/** Conservative envelope over every strip knot, not just four corners.
 * Each transfer is monotone in its primary coordinate, and piecewise
 * linear in the transverse coordinate for a fixed primary coordinate. */
export function sourceScanEnvelope(m:ScanBoundaryMap,x0:number,y0:number,x1:number,y1:number){
 const xs=[x0,x1,...m.vertical.filter(s=>s[0]>x0&&s[0]<x1).map(s=>s[0])];
 const ys=xs.flatMap(x=>[transfer(y0,m.targetY,at(m.vertical,x)),transfer(y1,m.targetY,at(m.vertical,x))]);
 const lo=Math.min(...ys),hi=Math.max(...ys);
 if(!m.horizontal.length)return [x0,lo,x1,hi] as const;
 const knots=[lo,hi,...m.horizontal.filter(s=>s[0]>lo&&s[0]<hi).map(s=>s[0])];
 const xx=knots.flatMap(y=>[transfer(x0,m.targetX,at(m.horizontal,y)),transfer(x1,m.targetX,at(m.horizontal,y))]);
 return [Math.min(...xx),lo,Math.max(...xx),hi] as const;
}
