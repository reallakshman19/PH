export interface ScanOrientationBand {
 angle:number;
 gain:number;
 points:number;
}
export interface RegionalScanOrientation {
 angle:number;
 kind:'uniform'|'straight'|'nonuniform'|'insufficient';
 bands:ScanOrientationBand[];
}
/** An affine correction is justified by agreement across occupied regions,
 * not by the best global histogram of unrelated text lanes. */
export function summarizeScanOrientation(bands:ScanOrientationBand[]):RegionalScanOrientation{
 const measured=bands.filter(b=>Number.isFinite(b.angle)&&Number.isFinite(b.gain)&&b.points>=180);
 if(measured.length<3)return {angle:0,kind:'insufficient',bands:measured};
 const informative=measured.filter(b=>b.gain>=1.035);
 let consensus:ScanOrientationBand[]=[];
 for(const b of informative){
  const group=informative.filter(c=>Math.abs(c.angle-b.angle)<=.5);
  if(group.length>consensus.length)consensus=group;
 }
 if(consensus.length>=3&&consensus.length>measured.length/2){
  const angles=consensus.map(b=>b.angle).sort((a,b)=>a-b);
  const angle=angles[Math.floor(angles.length/2)];
  if(informative.some(b=>Math.abs(b.angle-angle)>.75))return {angle:0,kind:'nonuniform',bands:measured};
  return Math.abs(angle)>=.25?{angle,kind:'uniform',bands:measured}:{angle:0,kind:'straight',bands:measured};
 }
 if(informative.length>=2&&Math.max(...informative.map(b=>b.angle))-Math.min(...informative.map(b=>b.angle))>.75)
  return {angle:0,kind:'nonuniform',bands:measured};
 return {angle:0,kind:informative.length?'insufficient':'straight',bands:measured};
}
/** Six independently scored spatial bands. Bilinear histogram deposition
 * removes integer-row aliasing; a two-row difference measures line contrast.
 * Samples are actual connected-component ink positions, not OCR text. */
export function estimateRegionalScanOrientation(samples:readonly number[],width:number,height:number):RegionalScanOrientation{
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<=0||height<=0)return summarizeScanOrientation([]);
 const strips:number[][]=Array.from({length:6},()=>[]);
 for(const i of samples){
  if(!Number.isSafeInteger(i)||i<0||i>=width*height)continue;
  const x=i%width,y=Math.floor(i/width);
  strips[Math.min(2,Math.floor(y*3/height))*2+(x<width/2?0:1)].push(i);
 }
 const bands:ScanOrientationBand[]=[];
 for(const points of strips){
  if(points.length<180)continue;
  const rows=new Float64Array(height+2);
  const score=(deg:number)=>{
   const a=deg*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
   rows.fill(0);
   for(const i of points){
    const x=i%width,y=Math.floor(i/width),r=(y-height/2)*c-(x-width/2)*s+height/2,k=Math.floor(r),f=r-k;
    if(k>=0&&k<height){rows[k]+=1-f;rows[k+1]+=f;}
   }
   let total=0;
   for(let k=2;k<height;k++)total+=(rows[k]-rows[k-2])**2;
   return total;
  };
  let best=0,value=score(0);
  const base=value;
  if(base<=0)continue;
  const consider=(a:number)=>{if(Math.abs(a)>15)return;const z=score(a);if(z>value){value=z;best=a;}};
  for(let a=-15;a<=15;a+=.5)consider(a);
  const coarse=best;
  for(let a=coarse-.5;a<=coarse+.5;a+=.125)consider(a);
  bands.push({angle:best,gain:value/base,points:points.length});
 }
 return summarizeScanOrientation(bands);
}
