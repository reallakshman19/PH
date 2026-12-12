import type { OcrPageResult, PdfRect } from './types';

/** Prefer explicit physical index over the legacy page number. */
export function resolveOcrSourcePageIndex(
 page:Pick<OcrPageResult,'pageIndex'|'pageNumber'>, fallbackIndex:number,
):number{
 if(typeof page.pageIndex==='number'&&Number.isSafeInteger(page.pageIndex)&&page.pageIndex>=0)return page.pageIndex;
 if(Number.isSafeInteger(page.pageNumber)&&page.pageNumber>=1)return page.pageNumber-1;
 return fallbackIndex;
}

function evidenceKey(page:OcrPageResult):string {
 return JSON.stringify([page.pageId??null,page.geometryProvenance??null,page.viewportTransform??null,
  page.width??null,page.height??null,page.orientationDeg??null,page.isBlankPage??null,
  page.blocks,page.words??[],page.lines??[],page.unlocatedText??[],page.sourceImageRegions??[],page.scanAnalysisImageRegions??[],page.scanBoundaryCorrection??null,page.rasterNumericFractions??[],page.nativeStoredReadingReferences??[]]);
}

/** One positioned page per physical index. Only equivalent evidence can be
 * discarded. Distinct records remain alternatives; no arbitrary geometry union. */
export function indexOcrSourcePages(pages:readonly OcrPageResult[]){
 const byIndex=new Map<number,OcrPageResult>(),duplicates:number[]=[];
 const alternatives=new Map<number,OcrPageResult[]>();
 const keys=new Map<number,Set<string>>();
 pages.forEach((page,i)=>{
  const index=resolveOcrSourcePageIndex(page,i);
  const existing=byIndex.get(index);
  if(!existing){byIndex.set(index,page);return;}
  duplicates.push(index);
  let seen=keys.get(index);
  if(!seen){seen=new Set([evidenceKey(existing)]);keys.set(index,seen);}
  const key=evidenceKey(page);
  if(seen.has(key))return;
  seen.add(key);
  const entries=alternatives.get(index)??[];
  entries.push(page);alternatives.set(index,entries);
 });
 return {byIndex,duplicates,alternatives};
}

/** Non-positioned recovery of readings that were never represented by a
 * structured block. Explicit source ownership wins; for legacy records with
 * no ownership, textual containment is only a deduplication aid, not geometry. */
export function sourceUnrepresentedText(page:OcrPageResult):string[]{
 const blocks=page.blocks.filter(block=>block.type!=='figure');
 const lineIds=new Set(blocks.flatMap(b=>b.lineIds??[])),wordIds=new Set(blocks.flatMap(b=>[...(b.wordIds??[]),...(b.type==='table'?(b.rows??[]).flatMap(r=>r.cells.flatMap(c=>c.wordIds??[])):[])]));
 const blockIds=new Set(blocks.map(b=>b.id));
 const normalized=(text:string)=>text.replace(/\s+/gu,' ').trim();
 const visible=blocks.map(block=>({rect:block.bbox??block.rect,text:normalized(block.type==='table'?(block.rows??[]).map(row=>row.cells.map(cell=>cell.text??'').join(' ')).join('\n')||block.text||'':block.latex??block.text??'')}));
 const valid=(r:PdfRect|undefined):r is PdfRect=>!!r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0;
 const represented=(text:string,rect:PdfRect|undefined)=>{
  const reading=normalized(text);
  if(!reading)return false;
  return visible.some(block=>{
   if(!block.text.includes(reading))return false;
   // Compatibility for historical OCR records lacking physical provenance.
   // For measured readings, text equality elsewhere is not ownership.
   if(page.geometryProvenance!=='pdf-user-space-v2'||!valid(rect)||!valid(block.rect))return true;
   const b=block.rect;
   const overlap=Math.max(0,Math.min(b.x+b.width,rect.x+rect.width)-Math.max(b.x,rect.x))*Math.max(0,Math.min(b.y+b.height,rect.y+rect.height)-Math.max(b.y,rect.y));
   return overlap>=rect.width*rect.height*.5;
  });
 };
 const result:string[]=[];
 const coveredLines=new Set<string>();
 const coveredWords=new Set<string>();
 const sourceIndex=resolveOcrSourcePageIndex(page,0),measured=page.geometryProvenance==='pdf-user-space-v2';
 const sourceWords=new Map<string,NonNullable<OcrPageResult['words']>>();
 for(const word of page.words??[]){const matches=sourceWords.get(word.id)??[];matches.push(word);sourceWords.set(word.id,matches);}
 for(const line of page.lines??[]){
  const text=line.text.trim();
  // Explicit measured cell/word claims override stale engine block/line links.
  // Retain the unrepresented portion, never replay the entire mixed line as verified content.
  if(measured&&line.pageIndex===sourceIndex&&line.wordIds.some(id=>wordIds.has(id))&&!line.wordIds.every(id=>wordIds.has(id))){
   const missing=[...new Set(line.wordIds.filter(id=>!wordIds.has(id)&&!coveredWords.has(id)))];
   const unique=missing.every(id=>{const entries=sourceWords.get(id);return entries?.length===1&&entries[0].pageIndex===sourceIndex&&(!page.pageId||entries[0].pageId===page.pageId);});
   const remainder=unique?missing.map(id=>sourceWords.get(id)![0].text.trim()).filter(Boolean).join(' '):'';
   if(remainder)result.push(remainder);else if(!unique&&text)result.push('Partially owned reading — inspect source: '+text);
   coveredLines.add(line.id);for(const id of line.wordIds)coveredWords.add(id);continue;
  }
  if(lineIds.has(line.id)||!!(line.blockId&&blockIds.has(line.blockId))||line.wordIds.length>0&&line.wordIds.every(id=>wordIds.has(id))||represented(text,line.bbox)){
   coveredLines.add(line.id);
   for(const id of line.wordIds)coveredWords.add(id);
  }else if(text){
   result.push(text);coveredLines.add(line.id);
   for(const id of line.wordIds)coveredWords.add(id);
  }
 }
 for(const word of page.words??[]){
  const text=word.text.trim();
  if(!text||wordIds.has(word.id)||coveredWords.has(word.id)||!!(word.lineId&&coveredLines.has(word.lineId))||!!(word.blockId&&blockIds.has(word.blockId)))continue;
  if(!represented(text,word.bbox))result.push(text);
 }
 return [...result,...(page.unlocatedText??[])].filter(text=>text.trim());
}
/** Editable recovery text, explicitly not a verified positioned reading.
 * Keep table delimiters and otherwise unrepresented lines and words. */
export function sourcePageAlternativeText(page:OcrPageResult):string {
 const blocks=page.blocks.map(block=>block.type==='table'
  ? (block.rows??[]).map(row=>row.cells.map(cell=>cell.text??'').join('\t')).join('\n') || block.text || ''
  : block.latex??block.text??'').filter(text=>text.trim());
 return [...blocks,...sourceUnrepresentedText(page)].join('\n');
}
