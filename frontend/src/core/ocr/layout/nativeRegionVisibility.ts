import type {OcrPageResult,OcrTableBlock,PdfRect} from '../types';
import {projectRectWithAffineTransform} from '../ocrViewportGeometry';
import {unionBoundingBoxes} from '../search/ocrSearchIndexEngine';
import {appendNativeStoredReadingReferences,captureNativeStoredReadingReference,indexNativeReadingWords,type NativeStoredReadingReference} from '../nativeStoredReadingRefs';

export type NativeRegionPaint='uniform'|'nonuniform'|'unknown';
type Sample=(rect:PdfRect)=>NativeRegionPaint;

/** Negative evidence only: a sufficiently sampled, exactly uniform rendered
 * region cannot corroborate stored text. Nonuniform pixels do NOT prove glyph
 * identity or visibility. No source strings enter the advisory. */
export function sampleRegionPaint(context:unknown,rect:PdfRect,width:number,height:number):NativeRegionPaint{
 if(!context||typeof (context as CanvasRenderingContext2D).getImageData!=='function')return 'unknown';
 if(![rect.x,rect.y,rect.width,rect.height,width,height].every(Number.isFinite)||rect.x<0||rect.y<0||rect.x+rect.width>width||rect.y+rect.height>height)return 'unknown';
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
 const words=page.words??[],byId=indexNativeReadingWords(page);
 const readingReferences:NativeStoredReadingReference[]=[];
 const capture=(blockId:string,rect:PdfRect,ids:readonly string[],omitted:readonly string[],cellId?:string)=>{
  const ref=captureNativeStoredReadingReference(page,blockId,rect,ids,omitted,byId,cellId);
  if(ref)readingReferences.push(ref);
 };
 const hidden=new Set<string>(),cache=new Map<string,NativeRegionPaint>();
 const partialCells=new Set<string>();
 const uniform=(id:string)=>{
  const w=byId.get(id);if(!w)return false;
  if(!cache.has(id))cache.set(id,sample(w.bbox));
  return cache.get(id)==='uniform';
 };
 const allUniform=(ids:readonly string[]|undefined)=>!!ids?.length&&ids.every(uniform);
 const blocks=page.blocks.flatMap(block=>{
  if(block.type!=='table'){
   if(allUniform(block.wordIds)){capture(block.id,block.bbox??block.rect,block.wordIds!,block.wordIds!);block.wordIds!.forEach(id=>hidden.add(id));return [];}
   const ids=block.wordIds??[];
   if(!ids.length||!ids.every(id=>byId.has(id)))return [block];
   const omitted=ids.filter(uniform);
   if(!omitted.length)return [block];
   capture(block.id,block.bbox??block.rect,ids,omitted);
   omitted.forEach(id=>hidden.add(id));
   const retained=ids.filter(id=>!hidden.has(id)).map(id=>byId.get(id)!);
   if(!retained.length)return [];
   const rect=unionBoundingBoxes(retained.map(w=>w.bbox));
   return [{...block,wordIds:retained.map(w=>w.id),text:retained.map(w=>w.text).join(' '),rect,bbox:rect,nativeTextRuns:undefined}];
  }
  const t=block as OcrTableBlock;
  let changed=false;
  const rows=t.rows.map(row=>({...row,cells:row.cells.map(cell=>{
   if(!allUniform(cell.sourceRunIds)){
    const omitted=(cell.sourceRunIds??[]).filter(uniform);
    if(omitted.length){partialCells.add(cell.id);capture(t.id,cell.bbox,cell.sourceRunIds!,omitted,cell.id);}
    return cell;
   }
   changed=true;capture(t.id,cell.bbox,cell.sourceRunIds!,cell.sourceRunIds!,cell.id);cell.sourceRunIds!.forEach(id=>hidden.add(id));
   return {...cell,text:'',runs:undefined,sourceRunIds:[],...(cell.wordIds?{wordIds:[]}:{}),sourceVisibility:'suppressed' as const};
  })}));
  if(!changed)return [block];
  return [{...t,rows,wordIds:t.wordIds?.filter(id=>!hidden.has(id)),text:rows.map(r=>r.cells.map(c=>c.text).join('\t')).join('\n'),verificationStatus:'draft' as const}];
 });
 if(!hidden.size&&!partialCells.size)return page;
 const retainedWords=words.filter(w=>!hidden.has(w.id)),retained=new Map(retainedWords.map(w=>[w.id,w]));
 const lines=(page.lines??[]).flatMap(line=>{
  if(!line.wordIds.some(id=>hidden.has(id)))return [line];
  const kept=line.wordIds.flatMap(id=>retained.get(id)??[]);
  if(!kept.length)return [];
  const bbox=unionBoundingBoxes(kept.map(w=>w.bbox));
  return [{...line,wordIds:kept.map(w=>w.id),text:kept.map(w=>w.text).join(' '),bbox,rect:bbox}];
 });
 const retainedLineIds=new Set(lines.map(line=>line.id));
 const projected=blocks.map(block=>({...block,...(block.lineIds?{lineIds:block.lineIds.filter(id=>retainedLineIds.has(id))}:{})}));
 return {...page,blocks:projected,words:retainedWords,lines,
  nativeStoredReadingReferences:appendNativeStoredReadingReferences(page.nativeStoredReadingReferences,readingReferences),diagnostics:[...(page.diagnostics??[]),
  ...(hidden.size?[{level:'warning' as const,code:'OCR_NATIVE_RENDER_DISAGREEMENT' as const,pageIndex:page.pageIndex,
   message:hidden.size+' stored native text run(s) had uniform rendered regions and were omitted from the visible document reading. Inspect the original source if needed.'}]:[]),
  ...Array.from(partialCells,targetId=>({level:'warning' as const,code:'OCR_NATIVE_RENDER_DISAGREEMENT' as const,pageIndex:page.pageIndex,targetId,
   message:'Some stored runs in this cell lack visible paint evidence. Original editable cell retained for source review.'}))]};
}
export function reconcileNativeCanvas(page:OcrPageResult,context:unknown,width:number,height:number){
 if(!nativePaintNeedsReconciliation(page)||!page.viewportTransform||!page.width||!page.height)return page;
 const sx=width/page.width,sy=height/page.height;
 return reconcileNativeRegionPaint(page,rect=>{
  const p=projectRectWithAffineTransform(rect,page.viewportTransform!);
  return sampleRegionPaint(context,{x:p.x*sx,y:p.y*sy,width:p.width*sx,height:p.height*sy},width,height);
 });
}

/** If a stored reading disappears or a cell remains disputed after actual
 * rendering, native-only extraction cannot establish complete source content.
 * Keep unaffected native evidence and use existing mixed OCR. */
const hasNonPaintingEvidence=(page:OcrPageResult)=>!!page.diagnostics?.some(d=>d.targetId?.startsWith('native-paint-nonpainting-'));
export function recoverEmptyNativeReading(before:OcrPageResult,after:OcrPageResult):OcrPageResult{
 if(before.pageType!=='bornDigital'||!before.words?.length)return after;
 const explicit=hasNonPaintingEvidence(after);
 if(!explicit&&!after.diagnostics?.some(d=>d.code==='OCR_NATIVE_RENDER_DISAGREEMENT'))return after;
 const retained=new Set((after.words??[]).map(w=>w.id));
 if(!explicit&&!before.words.some(w=>!retained.has(w.id))&&!after.diagnostics?.some(d=>d.code==='OCR_NATIVE_RENDER_DISAGREEMENT'&&d.targetId))return after;
 return {...after,pageType:'mixed',diagnostics:[...(after.diagnostics??[]),{
  level:'warning',code:'OCR_MIXED_FULL_PAGE_FALLBACK',pageIndex:after.pageIndex,
  message:'Some stored native readings lack corroborating visible evidence. Reading the rendered page with existing OCR while retaining unaffected native structure.'}]};
}

/** A suppressed native run outside all image footprints may conceal a
 * different visible reading. A masked image-only scan cannot recover it.
 * Do not describe a full page fallback as a verified image supplement. */
export function requiresUnmaskedNativeRecovery(before:OcrPageResult,after:OcrPageResult):boolean{
 if(after.pageType!=='mixed'||!before.words?.length)return false;
 if(hasNonPaintingEvidence(after))return true;
 if(!after.diagnostics?.some(d=>d.code==='OCR_NATIVE_RENDER_DISAGREEMENT'))return false;
 const retained=new Set((after.words??[]).map(w=>w.id));
 const images=before.sourceImageRegions??[];
 const inside=(box:PdfRect)=>images.some(r=>box.x>=r.x&&box.y>=r.y&&box.x+box.width<=r.x+r.width&&box.y+box.height<=r.y+r.height);
 if(before.words.some(w=>!retained.has(w.id)&&!inside(w.bbox)))return true;
 const disputed=new Set((after.diagnostics??[]).filter(d=>d.code==='OCR_NATIVE_RENDER_DISAGREEMENT'&&d.targetId).map(d=>d.targetId));
 return after.blocks.some(b=>b.type==='table'&&(b.rows??[]).some(row=>row.cells.some(cell=>disputed.has(cell.id)&&!inside(cell.bbox))));
}
export function markUnmaskedNativeRecovery(page:OcrPageResult):OcrPageResult{
 return {...page,diagnostics:[...(page.diagnostics??[]).filter(d=>d.code!=='OCR_MIXED_IMAGE_REGIONS'&&d.code!=='OCR_MIXED_FULL_PAGE_FALLBACK'),{
  level:'warning',code:'OCR_MIXED_FULL_PAGE_FALLBACK',pageIndex:page.pageIndex,
  message:'Native rendered evidence outside the image regions changed; whole-page OCR retained for source reconciliation.'}]};
}
