import type {OcrPageResult,OcrWord,PdfRect} from '../types';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {resolveOcrSourcePageIndex} from '../ocrPageSourceIndex';
const compact=(s:string)=>s.replace(/\s+/gu,'');
const right=(r:PdfRect)=>r.x+r.width,bottom=(r:PdfRect)=>r.y+r.height;
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
/** A cell's missing semantic alignment is not evidence for a zero left inset.
 * Recover a measured single-line origin only from exclusive, visible source
 * runs whose literal reading still agrees with that cell. Export only. */
export function projectSourceCellInk(page:OcrPageResult):OcrPageResult{
 if(page.geometryProvenance!=='pdf-user-space-v2'||!page.viewportTransform)return page;
 const transform=page.viewportTransform,index=resolveOcrSourcePageIndex(page,-1);
 if(index<0)return page;
 const words=new Map<string,OcrWord>(),duplicate=new Set<string>(),claims=new Map<string,number>();
 for(const word of page.words??[]){if(words.has(word.id))duplicate.add(word.id);words.set(word.id,word);}
 for(const b of page.blocks){
  const ids=b.type==='table'?(b.rows??[]).flatMap(row=>row.cells.flatMap(c=>[...new Set(c.sourceRunIds??c.wordIds??[])])):b.wordIds??[];
  for(const id of ids)claims.set(id,(claims.get(id)??0)+1);
 }
 let changed=false;
 const blocks=page.blocks.map(block=>{
  if(block.type!=='table'||block.source!=='native-pdf'||!block.rows)return block;
  return {...block,rows:block.rows.map(row=>({...row,cells:row.cells.map(cell=>{
   const ids=cell.sourceRunIds??[],style=cell.sourceStyle;
   const top=style?.borders?.top,bottomBorder=style?.borders?.bottom;
   if(!top||!bottomBorder||top.style==='none'||bottomBorder.style==='none'||!Number.isFinite(top.width)||!Number.isFinite(bottomBorder.width)||top.width!<=0||bottomBorder.width!<=0)return cell;
   if(!cell.text.trim()||cell.sourceVisibility||cell.rowSpan&&cell.rowSpan>1||cell.colSpan&&cell.colSpan>1||style?.alignment||style?.sourceAlignment||style?.sourceInsets?.left!==undefined||ids.length!==1)return cell;
   const owned=ids.flatMap(id=>words.get(id)??[]);
   if(owned.length!==ids.length||owned.some(w=>duplicate.has(w.id)||claims.get(w.id)!==1||w.source!=='native-pdf'||w.pageIndex!==index||(page.pageId&&w.pageId!==page.pageId)||w.blockId!==block.id)||compact(owned.map(w=>w.text).join(''))!==compact(cell.text))return cell;
   const box=projectRectWithAffineTransform(cell.bbox,transform),rects=owned.map(w=>projectRectWithAffineTransform(w.bbox,transform));
   const verticalTolerance=Math.max(top.width!,bottomBorder.width!);
   if(!valid(box)||rects.some(r=>!valid(r)||r.x<box.x||right(r)>right(box)||r.y<box.y-verticalTolerance||bottom(r)>bottom(box)+verticalTolerance)||Math.max(...rects.map(r=>r.y))>=Math.min(...rects.map(bottom)))return cell;
   const left=Math.min(...rects.map(r=>r.x))-box.x;
   changed=true;
   return {...cell,sourceStyle:{...style,sourceAlignment:'left' as const,sourceInsets:{...style?.sourceInsets,left,right:0}}};
  })}))};
 });
 return changed?{...page,blocks}:page;
}
