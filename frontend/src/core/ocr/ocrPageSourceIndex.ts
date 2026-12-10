import type { OcrPageResult } from './types';

/** One physical source index across extraction, correction and publication.
 * A selected legacy page's original number wins over its array position. */
export function resolveOcrSourcePageIndex(
 page:Pick<OcrPageResult,'pageIndex'|'pageNumber'>, fallbackIndex:number,
):number{
 if(typeof page.pageIndex==='number'&&Number.isSafeInteger(page.pageIndex)&&page.pageIndex>=0)return page.pageIndex;
 if(Number.isSafeInteger(page.pageNumber)&&page.pageNumber>=1)return page.pageNumber-1;
 return fallbackIndex;
}

/** Keep the same physical-page ownership across all document export routes. */
export function indexOcrSourcePages(pages:readonly OcrPageResult[]){
 const byIndex=new Map<number,OcrPageResult>(),duplicates:number[]=[];
 pages.forEach((page,i)=>{const index=resolveOcrSourcePageIndex(page,i);
  if(byIndex.has(index)){duplicates.push(index);return;}
  byIndex.set(index,page);
 });
 return {byIndex,duplicates};
}
