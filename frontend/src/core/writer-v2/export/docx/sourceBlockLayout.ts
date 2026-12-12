import {fitSourceTableLineBoxes,fitSourceParagraphAdvances,fitSourceVerticalInsets} from './sourceTableLineBoxes';
import type {PortableExportBlock} from './types';
import type {PdfRect,WriterPageSetupV2} from '../../types';
export interface SourceBlockRect extends PdfRect {laneRight?:number;linePitch?:number;lineCount?:number;lineInkHeight?:number;hangingBodyX?:number;exactNativeLines?:boolean;repeatedMarker?:boolean;lineAdvances?:readonly {text:string;width:number}[]}
/** Keep native Word flow editable. Apply measured horizontal indentation and
 * table width; vertical gaps are only between consecutive nonoverlapping
 * measured blocks, never invented absolute positioning. */
export function applySourceBlockLayout(blocks:PortableExportBlock[],rects:ReadonlyMap<string,SourceBlockRect>,setups:readonly (WriterPageSetupV2|undefined)[],loadedFonts?:ReadonlyMap<string,string>):PortableExportBlock[]{
 let previous:{page:number;bottom:number;extraLeading:number}|undefined;
 const seen=new Set<string>();
 let pendingSourcePage:number|undefined;
 const bodyRects=new Map<number,PdfRect[]>();
 for(const block of blocks){
  if(block.type==='image'||block.type==='pageBreak'||!block.elementId||block.pageIndex===undefined)continue;
  const r=rects.get(block.elementId);if(r){const list=bodyRects.get(block.pageIndex)??[];list.push(r);bodyRects.set(block.pageIndex,list);}
 }
 return blocks.map(block=>{
  if(block.type==='pageBreak'){previous=undefined;pendingSourcePage=block.toPageIndex;return block;}
  if(!block.elementId||block.pageIndex===undefined||seen.has(block.elementId))return block;
  const r=rects.get(block.elementId),s=setups[block.pageIndex];if(!r||!s||r.width<=0||r.height<=0)return block;
  seen.add(block.elementId);
  const usable=s.width-s.marginLeft-s.marginRight;
  const left=Math.max(0,Math.min(usable,r.x-s.marginLeft));
  // A physically disjoint lateral or vertical image can retain its source
  // anchor. Captioned or intersecting content remains in normal flow.
  const body=bodyRects.get(block.pageIndex)??[];
  if(block.type==='image'&&!block.caption&&body.length&&r.x>=0&&r.y>=0&&r.x+r.width<=s.width&&r.y+r.height<=s.height&&body.every(b=>r.y+r.height<=b.y||r.y>=b.y+b.height||r.x+r.width<=b.x||r.x>=b.x+b.width)){
   return {...block,sourceAnchor:{x:r.x,y:r.y},sourceIndent:undefined,sourceBefore:undefined};
  }
  const pageLeading=pendingSourcePage===block.pageIndex;
  pendingSourcePage=undefined;
  const gap=previous?.page===block.pageIndex?Math.max(0,r.y-previous.bottom-previous.extraLeading):Math.max(0,r.y-s.marginTop);
  const advances=previous?.page!==block.pageIndex||r.y+r.height>=previous.bottom;
  if(advances)previous={page:block.pageIndex,bottom:r.y+r.height,extraLeading:0};
  if(block.type==='paragraph'||block.type==='heading'){
   const available=usable-left;
   // A reconstructed source line already has a physical width. Word rounds
   // font sizes and may choose a metrically different installed face. Permit
   // one measured line envelope of spare blank right margin only when the
   // source occupies the lane and no other measured block claims that space.
   // This does not shrink any font or override an adjacent column boundary.
   const reserve=r.laneRight===undefined&&(r.lineCount??0)>1&&r.lineInkHeight&&r.width+r.lineInkHeight>=available?
    Math.max(0,Math.min(r.exactNativeLines?s.marginRight:r.lineInkHeight,s.marginRight)):0;
   const width=Math.max(1,Math.min(available+reserve,r.laneRight===undefined?available+reserve:Math.max(r.width,r.laneRight-r.x)));
   const maxFont=Math.max(0,...block.children.map(run=>run.style.fontSize??0));
   const singlePitch=r.lineCount===1&&r.lineInkHeight&&maxFont?Math.max(r.lineInkHeight,maxFont*1.15):undefined;
   const linePoints=r.linePitch??singlePitch??block.typography?.linePoints;
   // A line box includes leading outside the source ink envelope. Account
   // for it once in the next gap, rather than progressively adding it.
   if(advances&&previous&&linePoints&&r.lineCount&&r.lineInkHeight)previous.extraLeading=Math.max(0,linePoints*r.lineCount-r.height);
   const hanging=r.hangingBodyX!==undefined&&r.hangingBodyX>r.x&&r.hangingBodyX<r.x+width?r.hangingBodyX-r.x:undefined;
   return {...block,children:fitSourceParagraphAdvances(block,r.lineAdvances,width,loadedFonts),...(pageLeading&&gap>0?{sourceLeadingClearance:gap}:{}),sourceRightIndent:reserve>0?available-width:undefined,sourceLineMinimum:linePoints!==undefined&&(r.linePitch!==undefined||singlePitch!==undefined)?true:block.sourceLineMinimum,typography:{firstLine:undefined,line:undefined,tabInterval:undefined,tabStops:undefined,...block.typography,left:left+(r.repeatedMarker?0:hanging??0),right:Math.max(0,available-width),before:gap,after:0,linePoints,...(hanging!==undefined?{firstLine:r.repeatedMarker?0:-hanging,tabStops:[{position:left+hanging,alignment:'left' as const,leader:'none' as const}]}:{})}};
  }
  if(block.type==='image')return {...block,sourceIndent:left,sourceBefore:gap};
  if(block.type==='table'&&r.width<=usable+.5&&left+r.width<=usable+.5)return {...block,sourceWidth:r.width,sourceIndent:left,sourceBefore:gap,rows:block.rows.map(row=>({...row,cells:row.cells.map(cell=>{
   const fitted=fitSourceTableLineBoxes(cell,row.minHeight,loadedFonts);
   if(fitted!==cell||!Number.isFinite(row.minHeight)||(cell.rowSpan??1)>1||cell.children.some(c=>c.type!=='paragraph'))return fitted;
   // The old rough fallback reduced all four margins, changing line wrap
   // before the measured fit. Limit it to unknown vertical clearance.
   const paragraphs=cell.children.filter(c=>c.type==='paragraph');
   const height=paragraphs.reduce((total,p)=>total+Math.max(1,...p.children.map(c=>c.style.fontSize??cell.style?.fontSize??11))*Math.max(1,p.children.map(c=>c.text).join('').split('\n').length),0);
   const vertical=fitSourceVerticalInsets(height,row.minHeight!,cell.style);
   return vertical?{...cell,style:{...cell.style,...vertical}}:cell;
  })}))};
  return block;
 });
}
