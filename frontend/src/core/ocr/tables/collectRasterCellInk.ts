import {reconstructTable} from '../../../../packages/table-pro/src/reconstruction.js';
import {occupancy} from '../../../../packages/table-pro/src/core.js';
import type {RuledComponent} from '../../../../packages/table-pro/src/ruledComponents.js';
import {inspectCellInk,type CellInkEvidence,type CellRect} from './cellInk';
/** Sample original prepared pixels, not a rule-erased recognition image.
 * Reuse exactly the same logical master-cell topology as the table adapter. */
export function collectRasterCellInk(pixels:Uint8ClampedArray,width:number,height:number,components:readonly RuledComponent[],bounds:CellRect,tolerance:number):CellInkEvidence[]{
 if(pixels.length!==width*height*4||bounds.width!==width||bounds.height!==height||!Number.isInteger(bounds.x)||!Number.isInteger(bounds.y))return [];
 const gray=new Uint8Array(width*height);for(let i=0;i<gray.length;i++)gray[i]=Math.round(.299*pixels[i*4]+.587*pixels[i*4+1]+.114*pixels[i*4+2]);
 const evidence:CellInkEvidence[]=[];
 for(const c of components){
  const r=reconstructTable({region:c.region,lines:c.lines,tolerance,mode:'ruled',tokens:[]});
  if(r.method!=='ruled'||r.warnings.some(w=>w.includes('ambiguous merge group')))continue;
  const {bounds:masters}=occupancy(r.table),x=r.xBoundaries,y=r.yBoundaries;
  for(const b of masters.values()){const box={x:x[b.c0],y:y[b.r0],width:x[b.c1+1]-x[b.c0],height:y[b.r1+1]-y[b.r0]};const e=inspectCellInk(gray,width,height,{...box,x:box.x-bounds.x,y:box.y-bounds.y},tolerance);if(e)evidence.push({...e,box});}
 }
 return evidence;
}

/** Sample native-resolution pixels only in measured frames. The detector
 * may downsample the whole sheet, but cell ink remains on the OCR pixel plane.
 * Memory is bounded by the same worker pixel budget; no page-sized copy. */
export function collectOriginalFrameCellInk(bitmap:ImageBitmap,components:readonly RuledComponent[],bounds:CellRect,tolerance:number,maxPixels:number):CellInkEvidence[]{
 if(bounds.x!==0||bounds.y!==0||bounds.width!==bitmap.width||bounds.height!==bitmap.height)return [];
 let budget=maxPixels;
 const result:CellInkEvidence[]=[];
 for(const component of components){
  const r=component.region,left=Math.max(0,Math.floor(r.x)),top=Math.max(0,Math.floor(r.y));
  const right=Math.min(bitmap.width,Math.ceil(r.x+r.width)),bottom=Math.min(bitmap.height,Math.ceil(r.y+r.height));
  const width=right-left,height=bottom-top;
  if(width<2||height<2||width*height>budget)continue;
  budget-=width*height;
  const canvas=new OffscreenCanvas(width,height);
  try{
   const context=canvas.getContext('2d',{willReadFrequently:true});if(!context)continue;
   context.fillStyle='#fff';context.fillRect(0,0,width,height);
   context.drawImage(bitmap,left,top,width,height,0,0,width,height);
   result.push(...collectRasterCellInk(context.getImageData(0,0,width,height).data,width,height,[component],{x:left,y:top,width,height},tolerance));
  }finally{canvas.width=canvas.height=0;}
 }
 return result;
}
