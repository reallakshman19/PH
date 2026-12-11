import type {OcrPageResult,OcrWord,PdfRect} from '../types';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {resolveOcrSourcePageIndex} from '../ocrPageSourceIndex';
const compact=(text:string)=>text.replace(/\s+/gu,'');
const right=(r:PdfRect)=>r.x+r.width,bottom=(r:PdfRect)=>r.y+r.height;
const valid=(r:PdfRect)=>[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
/** A cell-wide center classification can be caused by the union of a long
 * first line and a short continuation. Independently prove each original
 * line and a common left origin, rather than centering every line. */
export function projectSourceMultilineCellOrigin(page:OcrPageResult):OcrPageResult{
 if(page.geometryProvenance!=='pdf-user-space-v2'||!page.viewportTransform)return page;
 const transform=page.viewportTransform,index=resolveOcrSourcePageIndex(page,-1);
 if(index<0)return page;
 const words=new Map<string,OcrWord>(),duplicate=new Set<string>(),claims=new Map<string,number>();
 for(const w of page.words??[]){if(words.has(w.id))duplicate.add(w.id);words.set(w.id,w);}
 for(const block of page.blocks){const ids=block.type==='table'?(block.rows??[]).flatMap(r=>r.cells.flatMap(c=>[...new Set(c.sourceRunIds??c.wordIds??[])])):block.wordIds??[];for(const id of ids)claims.set(id,(claims.get(id)??0)+1);}
 let changed=false;
 const blocks=page.blocks.map(block=>{
  if(block.type!=='table'||block.source!=='native-pdf'||!block.rows)return block;
  return {...block,rows:block.rows.map(row=>({...row,cells:row.cells.map(cell=>{
   const style=cell.sourceStyle,ids=cell.sourceRunIds??[],lines=cell.text.split('\n');
   const top=style?.borders?.top,base=style?.borders?.bottom;
   if(style?.alignment!=='center'||style.sourceAlignment||cell.sourceVisibility||cell.rowSpan&&cell.rowSpan>1||cell.colSpan&&cell.colSpan>1||lines.length<2||lines.some(line=>!line.trim())||ids.length<lines.length||new Set(ids).size!==ids.length||!top||!base||top.style==='none'||base.style==='none'||!Number.isFinite(top.width)||!Number.isFinite(base.width)||top.width!<=0||base.width!<=0)return cell;
   const owned=ids.flatMap(id=>words.get(id)??[]);
   if(owned.length!==ids.length||owned.some(w=>duplicate.has(w.id)||claims.get(w.id)!==1||w.source!=='native-pdf'||w.pageIndex!==index||(page.pageId&&w.pageId!==page.pageId)||w.blockId!==block.id))return cell;
   const box=projectRectWithAffineTransform(cell.bbox,transform),tol=Math.max(top.width!,base.width!);
   const runs=owned.map(w=>({text:w.text,box:projectRectWithAffineTransform(w.bbox,transform)})).sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x);
   if(!valid(box)||runs.some(({box:r})=>!valid(r)||r.x<box.x||right(r)>right(box)||r.y<box.y-tol||bottom(r)>bottom(box)+tol))return cell;
   const bands:typeof runs[]=[];
   for(const r of runs){const last=bands.at(-1);if(last&&Math.max(...last.map(x=>x.box.y),r.box.y)<Math.min(...last.map(x=>bottom(x.box)),bottom(r.box)))last.push(r);else bands.push([r]);}
   if(bands.length!==lines.length||bands.some((band,i)=>compact(band.sort((a,b)=>a.box.x-b.box.x).map(r=>r.text).join(''))!==compact(lines[i])))return cell;
   const starts=bands.map(b=>b[0].box.x),ends=bands.map(b=>Math.max(...b.map(r=>right(r.box))));
   if(Math.max(...starts)-Math.min(...starts)>tol||Math.max(...ends)-Math.min(...ends)<=tol)return cell;
   changed=true;
   return {...cell,sourceStyle:{...style,sourceAlignment:'left' as const,sourceInsets:{...style.sourceInsets,left:Math.min(...starts)-box.x,right:0}}};
  })}))};
 });
 return changed?{...page,blocks}:page;
}
