import {scanToSource,type ScanBoundaryMap} from './scanBoundaryMap';
/** Full-resolution inverse resampling, preserving source pixels outside
 * the sheet and never replacing OCR literals. */
export function resampleScanBoundary(source:Uint8ClampedArray,width:number,height:number,map:ScanBoundaryMap,signal?:AbortSignal){
 if(source.length!==width*height*4)throw new Error('Invalid scan raster dimensions');
 const out=new Uint8ClampedArray(source.length);
 for(let y=0;y<height;y++){
  if(y%32===0)signal?.throwIfAborted();
  for(let x=0;x<width;x++){
   const p=scanToSource(map,(x+.5)/width,(y+.5)/height);
   const sx=Math.min(width-1,Math.max(0,p[0]*width-.5)),sy=Math.min(height-1,Math.max(0,p[1]*height-.5));
   const a=Math.floor(sx),b=Math.floor(sy),c=Math.min(a+1,width-1),d=Math.min(b+1,height-1),u=sx-a,v=sy-b;
   const i=(y*width+x)*4,j=(b*width+a)*4,k=(b*width+c)*4,l=(d*width+a)*4,m=(d*width+c)*4;
   for(let z=0;z<4;z++)out[i+z]=(source[j+z]*(1-u)+source[k+z]*u)*(1-v)+(source[l+z]*(1-u)+source[m+z]*u)*v;
  }
 }
 return out;
}
