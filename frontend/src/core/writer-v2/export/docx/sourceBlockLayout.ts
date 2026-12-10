import type {PortableExportBlock} from './types';
import type {PdfRect,WriterPageSetupV2} from '../../types';
export interface SourceBlockRect extends PdfRect {laneRight?:number;linePitch?:number}
/** Keep native Word flow editable. Apply measured horizontal indentation and
 * table width; vertical gaps are only between consecutive nonoverlapping
 * measured blocks, never invented absolute positioning. */
export function applySourceBlockLayout(blocks:PortableExportBlock[],rects:ReadonlyMap<string,SourceBlockRect>,setups:readonly (WriterPageSetupV2|undefined)[]):PortableExportBlock[]{
 let previous:{page:number;bottom:number}|undefined;
 const seen=new Set<string>();
 return blocks.map(block=>{
  if(block.type==='pageBreak'){previous=undefined;return block;}
  if(!block.elementId||block.pageIndex===undefined||seen.has(block.elementId))return block;
  const r=rects.get(block.elementId),s=setups[block.pageIndex];if(!r||!s||r.width<=0||r.height<=0)return block;
  seen.add(block.elementId);
  const usable=s.width-s.marginLeft-s.marginRight;
  const left=Math.max(0,Math.min(usable,r.x-s.marginLeft));
  const gap=previous?.page===block.pageIndex?Math.max(0,r.y-previous.bottom):Math.max(0,r.y-s.marginTop);
  previous={page:block.pageIndex,bottom:r.y+r.height};
  if(block.type==='paragraph'||block.type==='heading'){
   const width=Math.max(1,Math.min(usable-left,r.laneRight===undefined?usable-left:Math.max(r.width,r.laneRight-r.x)));
   const linePoints=r.linePitch??block.typography?.linePoints;
   return {...block,typography:{firstLine:undefined,line:undefined,linePoints:undefined,tabInterval:undefined,tabStops:undefined,...block.typography,left,right:Math.max(0,usable-left-width),before:gap,after:0,linePoints}};
  }
  if(block.type==='image')return {...block,sourceIndent:left,sourceBefore:gap};
  if(block.type==='table'&&r.width<=usable+.5&&left+r.width<=usable+.5)return {...block,sourceWidth:r.width,sourceIndent:left,rows:block.rows.map(row=>({...row,cells:row.cells.map(cell=>{
   const paragraphs=cell.children.filter(c=>c.type==='paragraph');
   const height=paragraphs.reduce((total,p)=>total+Math.max(1,...p.children.map(c=>c.style.fontSize??cell.style?.fontSize??11))*Math.max(1,p.children.map(c=>c.text).join('').split('\n').length),0);
   const padding=Number.isFinite(row.minHeight)&&!cell.rowSpan?Math.min(cell.style?.padding??6,Math.max(0,(row.minHeight!-height)/2)):cell.style?.padding;
   return {...cell,style:{...cell.style,padding},children:cell.children};
  })}))};
  return block;
 });
}
