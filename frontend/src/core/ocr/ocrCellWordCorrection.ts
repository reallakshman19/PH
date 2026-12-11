import type {OcrTableCell,OcrWord} from './types';
/** Only exact ordered token evidence may project word edits into a cell.
 * Preserve separators and repeated occurrences, never replace by substring
 * search across other cells. Explicit cell edits take precedence upstream. */
export function correctedCellWordReading(cell:OcrTableCell,raw:ReadonlyMap<string,OcrWord>,updated:ReadonlyMap<string,OcrWord>,unique:ReadonlySet<string>):string|undefined{
 const ids=cell.sourceRunIds??cell.wordIds;
 if(!ids?.length||!ids.every(id=>unique.has(id)&&raw.has(id)&&updated.has(id)))return;
 let cursor=0,result='',changed=false;
 for(const id of ids){
  const before=raw.get(id)!.text,after=updated.get(id)!.text;
  if(!before)return;
  while(cursor<cell.text.length&&/\s/u.test(cell.text[cursor])){result+=cell.text[cursor++];}
  if(!cell.text.startsWith(before,cursor))return;
  result+=after;cursor+=before.length;changed||=before!==after;
 }
 const rest=cell.text.slice(cursor);
 if(rest.trim()||!changed)return;
 return result+rest;
}
