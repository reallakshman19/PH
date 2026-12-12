import {reconstructTable} from '../../../../packages/table-pro/src/reconstruction.js';
import {occupancy} from '../../../../packages/table-pro/src/core.js';
import type {RuledComponent} from '../../../../packages/table-pro/src/ruledComponents.js';
import {inspectCellInk,type CellInkEvidence,type CellRect} from './cellInk';
/** Sample original prepared pixels, not a rule-erased recognition image.
 * Reuse exactly the same logical master-cell topology as the table adapter. */
export function collectRasterCellInk(pixels:Uint8ClampedArray,width:number,height:number,components:readonly RuledComponent[],bounds:CellRect,tolerance:number):CellInkEvidence[]{
 if(pixels.length!==width*height*4||bounds.width!==width||bounds.height!==height||bounds.x!==0||bounds.y!==0)return [];
 const gray=new Uint8Array(width*height);for(let i=0;i<gray.length;i++)gray[i]=Math.round(.299*pixels[i*4]+.587*pixels[i*4+1]+.114*pixels[i*4+2]);
 const evidence:CellInkEvidence[]=[];
 for(const c of components){
  const r=reconstructTable({region:c.region,lines:c.lines,tolerance,mode:'ruled',tokens:[]});
  if(r.method!=='ruled'||r.warnings.some(w=>w.includes('ambiguous merge group')))continue;
  const {bounds:masters}=occupancy(r.table),x=r.xBoundaries,y=r.yBoundaries;
  for(const b of masters.values()){const box={x:x[b.c0],y:y[b.r0],width:x[b.c1+1]-x[b.c0],height:y[b.r1+1]-y[b.r0]};const e=inspectCellInk(gray,width,height,box,tolerance);if(e)evidence.push(e);}
 }
 return evidence;
}
