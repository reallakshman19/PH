import type {OcrPageResult,OcrTableBlock,PdfRect} from '../types';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {unionBoundingBoxes} from '../search/ocrSearchIndexEngine';

export type NativeRegionPaint='uniform'|'nonuniform'|'unknown';
type Sample=(rect:PdfRect)=>NativeRegionPaint;

/** Negative evidence only: a sufficiently sampled, exactly uniform rendered
 * region cannot corroborate stored text. Nonuniform pixels do NOT prove glyph
 * identity or visibility. No source strings enter the advisory. */
export function sampleRegionPaint(context:unknown,rect:PdfRect,width:number,height:number):NativeRegionPaint{
 if(!context||typeof (context as CanvasRenderingContext2D).getImageData!=='function')return 'unknown';
 const x=Math.max(0,Math.floor(rect.x)),y=Math.max(0,Math.floor(rect.y));
 const right=Math.min(width,Math.ceil(rect.x+rect.width)),bottom=Math.min(height,Math.ceil(rect.y+rect.height));
 const w=right-x,h=bottom-y;
 if(w<4||h<4||w*h>1_000_000)return 'unknown';
 try{
  const data=(context as CanvasRenderingContext2D).getImageData(x,y,w,h).data;
  if(data.length!==w*h*4)return 'unknown';
  for(let i=4;i<data.length;i+=4)if(data[i]!==data[0]||data[i+1]!==data[1]||data[i+2]!==data[2]||data[i+3]!==data[3])return 'nonuniform';
  return 'uniform';
 }catch{return 'unknown';}
}
export function nativePaintNeedsReconciliation(page:OcrPageResult|undefined){
 return !!page?.diagnostics?.some(d=>d.targetId?.startsWith('native-paint-'));
}
/** Preserve table topology and only suppress a complete source-owned block or
 * cell when every associated measured run has negative render evidence.
 * Partial runs are not reconstructed from guessed glyphs. The source PDF
 * remains unchanged and can be inspected in its original viewer. */
export function reconcileNativeRegionPaint(page:OcrPageResult,sample:Sample):OcrPageResult{
 const words=page.words??[],byId=new Map(words.map(w=>[w.id,w]));
 const hidden=new Set<string>(),cache=new Map<string,NativeRegionPaint>();
 const uniform=(id:string)=>{
  const w=byId.get(id);if(!w)return false;
  if(!cache.has(id))cache.set(id,sample(w.bbox));
  return cache.get(id)==='uniform';
 };
 const allUniform=(ids:readonly string[]|undefined)=>!!ids?.length&&ids.every(uniform);
 const blocks=page.blocks.flatMap(block=>{
  if(allUniform(block.wordIds)){block.wordIds!.forEach(id=>hidden.add(id));return [];}
  if(block.type!=='table'){
   const ids=block.wordIds??[];
   if(!ids.length||!ids.every(id=>byId.has(id)))return [block];
   const omitted=ids.filter(uniform);
   if(!omitted.length)return [block];
   omitted.forEach(id=>hidden.add(id));
   const retained=ids.filter(id=>!hidden.has(id)).map(id=>byId.get(id)!);
   if(!retained.length)return [];
   const rect=unionBoundingBoxes(retained.map(w=>w.bbox));
   return [{...block,wordIds:retained.map(w=>w.id),text:retained.map(w=>w.text).join(' '),rect,bbox:rect,nativeTextRuns:undefined}];
  }
  const t=block as OcrTableBlock;
  let changed=false;
  const rows=t.rows.map(row=>({...row,cells:row.cells.map(cell=>{
   if(!allUniform(cell.sourceRunIds))return cell;
   changed=true;cell.sourceRunIds!.forEach(id=>hidden.add(id));
   return {...cell,text:'',runs:undefined,sourceRunIds:[]};
  })}));
  if(!changed)return [block];
  return [{...t,rows,wordIds:t.wordIds?.filter(id=>!hidden.has(id)),text:rows.map(r=>r.cells.map(c=>c.text).join('\t')).join('\n'),verificationStatus:'draft' as const}];
 });
 if(!hidden.size)return page;
 const retainedWords=words.filter(w=>!hidden.has(w.id)),retained=new Map(retainedWords.map(w=>[w.id,w]));
 const lines=(page.lines??[]).flatMap(line=>{
  if(!line.wordIds.some(id=>hidden.has(id)))return [line];
  const kept=line.wordIds.flatMap(id=>retained.get(id)??[]);
  if(!kept.length)return [];
  const bbox=unionBoundingBoxes(kept.map(w=>w.bbox));
  return [{...line,wordIds:kept.map(w=>w.id),text:kept.map(w=>w.text).join(' '),bbox,rect:bbox}];
 });
 return {...page,blocks,words:retainedWords,lines,diagnostics:[...(page.diagnostics??[]),{
  level:'warning',code:'OCR_NATIVE_RENDER_DISAGREEMENT',pageIndex:page.pageIndex,
  message:hidden.size+' stored native text run(s) had uniform rendered regions and were omitted from the visible document reading. Inspect the original source if needed.'
 }]};
}
export function reconcileNativeCanvas(page:OcrPageResult,context:unknown,width:number,height:number){
 if(!nativePaintNeedsReconciliation(page)||!page.viewportTransform||!page.width||!page.height)return page;
 const sx=width/page.width,sy=height/page.height;
 return reconcileNativeRegionPaint(page,rect=>{
  const p=projectRectWithAffineTransform(rect,page.viewportTransform!);
  return sampleRegionPaint(context,{x:p.x*sx,y:p.y*sy,width:p.width*sx,height:p.height*sy},width,height);
 });
}
