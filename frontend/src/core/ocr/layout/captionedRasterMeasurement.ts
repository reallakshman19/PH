import type {PdfRect} from '../types';

export interface CaptionedRasterMeasurement {
 rect:PdfRect;
 residualInkPixels:number;
}

/** Measure actual visible ink rather than deriving a graphic outline from
 * text coordinates. Text masks only remove evidence from the diagnostic
 * analysis; no source pixels are modified. Unowned substantial paint
 * outside the figure retains the original image projection. */
export function measureCaptionedRaster(
 rgba:Uint8ClampedArray,width:number,height:number,band:PdfRect,
 textMasks:readonly PdfRect[],pixelsPerPoint:number,
):CaptionedRasterMeasurement|undefined{
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<=0||height<=0||
    rgba.length!==width*height*4||!Number.isFinite(pixelsPerPoint)||pixelsPerPoint<=0)return;
 const bounds=(r:PdfRect)=>({
  x0:Math.max(0,Math.floor(r.x)),y0:Math.max(0,Math.floor(r.y)),
  x1:Math.min(width,Math.ceil(r.x+r.width)),y1:Math.min(height,Math.ceil(r.y+r.height)),
 });
 const b=bounds(band);
 if(b.x1<=b.x0||b.y1<=b.y0)return;
 const mask=new Uint8Array(width*height);
 for(const r of textMasks){
  if(![r.x,r.y,r.width,r.height].every(Number.isFinite)||r.width<=0||r.height<=0)return;
  const m=bounds(r);
  for(let y=m.y0;y<m.y1;y++)mask.fill(1,y*width+m.x0,y*width+m.x1);
 }
 let x0=width,y0=height,x1=-1,y1=-1,residualInkPixels=0;
 // A few sub-point antialiasing/speckle pixels need not become image
 // objects. Record their count and fall back for significant extra paint.
 const allowance=Math.max(1,Math.ceil(4*pixelsPerPoint*pixelsPerPoint));
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=y*width+x,j=i*4;
  if(mask[i]||rgba[j+3]===0||Math.min(rgba[j],rgba[j+1],rgba[j+2])>=240)continue;
  if(x<b.x0||x>=b.x1||y<b.y0||y>=b.y1){
   if(++residualInkPixels>allowance)return;
  }else{x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}
 }
 if(x1<x0||y1<y0)return;
 const pad=Math.ceil(pixelsPerPoint);
 x0=Math.max(b.x0,x0-pad);y0=Math.max(b.y0,y0-pad);
 x1=Math.min(b.x1,x1+1+pad);y1=Math.min(b.y1,y1+1+pad);
 return {rect:{x:x0,y:y0,width:x1-x0,height:y1-y0},residualInkPixels};
}
