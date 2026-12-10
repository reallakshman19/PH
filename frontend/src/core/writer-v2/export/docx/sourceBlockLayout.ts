import type {PortableExportBlock} from './types';
import type {PdfRect,WriterPageSetupV2} from '../../types';
export interface SourceBlockRect extends PdfRect {laneRight?:number;linePitch?:number;lineCount?:number;lineInkHeight?:number}
/** Keep native Word flow editable. Apply measured horizontal indentation and
 * table width; vertical gaps are only between consecutive nonoverlapping
 * measured blocks, never invented absolute positioning. */
export function applySourceBlockLayout(blocks:PortableExportBlock[],rects:ReadonlyMap<string,SourceBlockRect>,setups:readonly (WriterPageSetupV2|undefined)[]):PortableExportBlock[]{
 let previous:{page:number;bottom:number;extraLeading:number}|undefined;
 const seen=new Set<string>();
 const firstBody=new Map<number,number>();
 for(const block of blocks){
  if(block.type==='image'||block.type==='pageBreak'||!block.elementId||block.pageIndex===undefined)continue;
  const r=rects.get(block.elementId);if(r)firstBody.set(block.pageIndex,Math.min(firstBody.get(block.pageIndex)??Infinity,r.y));
 }
 return blocks.map(block=>{
  if(block.type==='pageBreak'){previous=undefined;return block;}
  if(!block.elementId||block.pageIndex===undefined||seen.has(block.elementId))return block;
  const r=rects.get(block.elementId),s=setups[block.pageIndex];if(!r||!s||r.width<=0||r.height<=0)return block;
  seen.add(block.elementId);
  const usable=s.width-s.marginLeft-s.marginRight;
  const left=Math.max(0,Math.min(usable,r.x-s.marginLeft));
  // Only image placements wholly above the first measured body block can be
  // positioned independently of body flow. Other images remain inline.
  if(block.type==='image'&&!block.caption&&r.x>=0&&r.y>=0&&r.x+r.width<=s.width&&r.y+r.height<=(firstBody.get(block.pageIndex)??0)&&r.y+r.height<=s.height){
   return {...block,sourceAnchor:{x:r.x,y:r.y},sourceIndent:undefined,sourceBefore:undefined};
  }
  const gap=previous?.page===block.pageIndex?Math.max(0,r.y-previous.bottom-previous.extraLeading):Math.max(0,r.y-s.marginTop);
  previous={page:block.pageIndex,bottom:r.y+r.height,extraLeading:0};
  if(block.type==='paragraph'||block.type==='heading'){
   const available=usable-left;
   // A reconstructed source line already has a physical width. Word rounds
   // font sizes and may choose a metrically different installed face. Permit
   // one measured line envelope of spare blank right margin only when the
   // source occupies the lane and no other measured block claims that space.
   // This does not shrink any font or override an adjacent column boundary.
   const reserve=r.laneRight===undefined&&(r.lineCount??0)>1&&r.lineInkHeight&&r.width+r.lineInkHeight>=available?
    Math.max(0,Math.min(r.lineInkHeight,s.marginRight)):0;
   const width=Math.max(1,Math.min(available+reserve,r.laneRight===undefined?available+reserve:Math.max(r.width,r.laneRight-r.x)));
   const maxFont=Math.max(0,...block.children.map(run=>run.style.fontSize??0));
   const singlePitch=r.lineCount===1&&r.lineInkHeight&&maxFont?Math.max(r.lineInkHeight,maxFont*1.15):undefined;
   const linePoints=r.linePitch??singlePitch??block.typography?.linePoints;
   // A line box includes leading outside the source ink envelope. Account
   // for it once in the next gap, rather than progressively adding it.
   if(linePoints&&r.lineCount&&r.lineInkHeight)previous.extraLeading=Math.max(0,linePoints*r.lineCount-r.height);
   return {...block,sourceRightIndent:reserve>0?available-width:undefined,typography:{firstLine:undefined,line:undefined,tabInterval:undefined,tabStops:undefined,...block.typography,left,right:Math.max(0,available-width),before:gap,after:0,linePoints}};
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
