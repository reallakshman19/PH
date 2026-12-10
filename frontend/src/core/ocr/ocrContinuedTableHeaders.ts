import type {OcrDocumentResult,OcrTableBlock,OcrPageResult,OcrAnyBlock} from './types';
import {indexOcrSourcePages} from './ocrPageSourceIndex';
import {sortPageBlocksInReadingOrder} from './layout/readingOrderSorter';
import {importOcrTable} from './ocrTableImport';
/** Never join unrelated engineering tables on similar geometry alone.
 * Only an explicit numbered continuation and identical complete header
 * identify related fragments; preserve each source page and physical row.
 * Repeat-header is export metadata, not an invented source cell. */
const label=(block:OcrAnyBlock|undefined)=>{
 if(!block||block.type!=='caption')return;
 const m=/^\s*table\s+([\p{L}\p{N}]+(?:[.-][\p{L}\p{N}]+)*)(?=\s|:|\(|$)/iu.exec(block.text??'');
 if(!m)return;
 return {id:m[1].toLocaleLowerCase('en-US'),continued:/\b(?:continued|cont\.?)(?=\s|\)|\.|$)/iu.test(block.text??'')};
};
function header(table:OcrTableBlock,page:OcrPageResult){
 if(table.verificationStatus==='draft'||table.readingWarnings?.length||table.rows.length<2)return;
 try{
  const imported=importOcrTable(table,{viewportTransform:page.viewportTransform});
  if(imported.warnings.length)return;
  const row=imported.data.rows[0]?.cells;
  if(!row?.length||row.length<2||row.some(c=>!c.text.trim()||c.mergedInto||(c.rowSpan??1)>1||(c.colSpan??1)>1))return;
  return JSON.stringify(row.map(c=>c.text.trim().replace(/\s+/gu,' ')));
 }catch{return;}
}
export interface OcrTableContinuation {previousPage:number;previousTable:string;nextPage:number;nextTable:string;nextCaption:string}
export function findContinuedTablePairs(document:OcrDocumentResult):OcrTableContinuation[]{
 const {byIndex,alternatives}=indexOcrSourcePages(document.pages);
 const ordered=[...byIndex.entries()].sort((a,b)=>a[0]-b[0]);
 const pairs:OcrTableContinuation[]=[];
 for(let i=1;i<ordered.length;i++){
  const [previousIndex,previous]=ordered[i-1],[nextIndex,next]=ordered[i];
  if(nextIndex!==previousIndex+1||alternatives.has(previousIndex)||alternatives.has(nextIndex))continue;
  if(!['success','complete'].includes(previous.status)||!['success','complete'].includes(next.status))continue;
  const a=sortPageBlocksInReadingOrder(previous).blocks,b=sortPageBlocksInReadingOrder(next).blocks;
  const prior=a.at(-1),current=b[1],priorLabel=label(a.at(-2)),nextLabel=label(b[0]);
  if(!prior||prior.type!=='table'||!current||current.type!=='table'||!priorLabel||!nextLabel?.continued||priorLabel.id!==nextLabel.id)continue;
  const p=header(prior as OcrTableBlock,previous),q=header(current as OcrTableBlock,next);
  if(p&&p===q)pairs.push({previousPage:previousIndex,previousTable:prior.id,nextPage:nextIndex,nextTable:current.id,nextCaption:b[0].id});
 }
 return pairs;
}
export function findContinuedTableHeaders(document:OcrDocumentResult){
 const matched=new Map<number,Set<string>>();
 const record=(i:number,id:string)=>{const set=matched.get(i)??new Set<string>();set.add(id);matched.set(i,set);};
 for(const pair of findContinuedTablePairs(document)){record(pair.previousPage,pair.previousTable);record(pair.nextPage,pair.nextTable);}
 return matched;
}
