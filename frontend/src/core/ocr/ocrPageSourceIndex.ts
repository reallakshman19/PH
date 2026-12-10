import type { OcrPageResult } from './types';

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
  page.blocks,page.words??[],page.lines??[],page.unlocatedText??[],page.sourceImageRegions??[]]);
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

/** Editable recovery text, explicitly not a verified positioned reading.
 * Keep table delimiters and all available text; alternate graphics are not
 * cropped using potentially stale physical coordinates. */
export function sourcePageAlternativeText(page:OcrPageResult):string {
 const blocks=page.blocks.map(block=>block.type==='table'
  ? (block.rows??[]).map(row=>row.cells.map(cell=>cell.text??'').join('\t')).join('\n') || block.text || ''
  : block.latex??block.text??'').filter(text=>text.trim());
 const fallback=blocks.length?blocks:page.lines?.length?page.lines.map(line=>line.text):page.words?.map(word=>word.text)??[];
 return [...fallback,...(page.unlocatedText??[])].filter(text=>text.trim()).join('\n');
}
