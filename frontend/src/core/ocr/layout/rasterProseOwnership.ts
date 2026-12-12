import type {OcrAffineTransform,OcrAnyBlock,OcrLine,OcrPageResult,OcrTableBlock,OcrWord} from '../types';
import {measureBodyColumnGroups} from './readingOrderSorter';

interface Input {
 pageIndex:number; width:number;height:number;words:readonly OcrWord[];lines:readonly OcrLine[];
 blocks:readonly OcrAnyBlock[];viewportTransform?:OcrAffineTransform;
}
/** A competing whitespace table cannot consume complete independent
 * paragraphs merely because their physical lines align across a gutter.
 * Only positive multi-line, sentence-continuation and ownership evidence
 * is used. Printed ruled topology is handled separately by the caller. */
export function createRasterProseTableConflict(input:Input):(table:OcrTableBlock)=>boolean{
 if(!input.viewportTransform)return ()=>false;
 const words=new Map<string,OcrWord[]>(),lines=new Map<string,OcrLine[]>(),claims=new Map<string,number>();
 for(const w of input.words){const a=words.get(w.id)??[];a.push(w);words.set(w.id,a);}
 for(const l of input.lines){const a=lines.get(l.id)??[];a.push(l);lines.set(l.id,a);}
 for(const b of input.blocks)for(const id of new Set(b.wordIds??[]))claims.set(id,(claims.get(id)??0)+1);
 const witnessed=new Set<string>();
 for(const b of input.blocks){
  if(b.type!=='paragraph'||b.source==='native-pdf'||!b.wordIds?.length||new Set(b.wordIds).size!==b.wordIds.length||
   !b.lineIds||b.lineIds.length<3||new Set(b.lineIds).size!==b.lineIds.length||!/[.!?]\s*$/u.test(b.text??''))continue;
  const ls=b.lineIds.map(id=>lines.get(id));
  if(ls.some(l=>l?.length!==1||l[0].pageIndex!==input.pageIndex||l[0].source==='native-pdf'||l[0].blockId!==b.id||!l[0].wordIds.length))continue;
  const complete=ls.map(l=>l![0]),ids=complete.flatMap(l=>l.wordIds);
  if(ids.length!==b.wordIds.length||new Set(ids).size!==ids.length||ids.some((id,i)=>id!==b.wordIds![i]||claims.get(id)!==1||words.get(id)?.length!==1))continue;
  if(complete.some(l=>l.wordIds.some(id=>{const w=words.get(id)![0];return w.blockId!==b.id||w.lineId!==l.id||w.pageIndex!==input.pageIndex||w.source==='native-pdf'||!w.rasterEvidence;})))continue;
  // Two witnessed wrapped line transitions distinguish narrative prose
  // from a stack of compact labels. No language dictionary is used.
  const continuations=complete.slice(0,-1).filter((l,i)=>!/[.!?:;]\s*$/u.test(l.text)&&/^\s*\p{Ll}/u.test(complete[i+1].text)).length;
  if(continuations>=2)witnessed.add(b.id);
 }
 const page:OcrPageResult={pageIndex:input.pageIndex,pageNumber:input.pageIndex+1,status:'success',width:input.width,height:input.height,geometryProvenance:'pdf-user-space-v2',viewportTransform:input.viewportTransform,blocks:[...input.blocks]};
 const lanes=measureBodyColumnGroups(page);if(!lanes)return ()=>false;
 const left=new Set(lanes.left.filter(i=>witnessed.has(i.block.id)).map(i=>i.block.id)),right=new Set(lanes.right.filter(i=>witnessed.has(i.block.id)).map(i=>i.block.id));
 const byId=new Map(input.blocks.map(b=>[b.id,b]));
 if(byId.size!==input.blocks.length)return ()=>false;
 return table=>{
  if(table.rows.length<3||table.rows.some(r=>r.cells.length!==2)||!table.wordIds?.length||new Set(table.wordIds).size!==table.wordIds.length)return false;
  const owners=table.wordIds.map(id=>words.get(id)?.[0]?.blockId);
  if(owners.some(id=>!id||(!left.has(id)&&!right.has(id))))return false;
  const a=[...new Set(owners.filter(id=>left.has(id!)))],b=[...new Set(owners.filter(id=>right.has(id!)))];
  if(!a.length||!b.length||table.source==='ocr-straight-rules')return false;
  const claimed=new Set(table.wordIds);
  const cellIds=table.rows.flatMap(row=>row.cells.flatMap(cell=>cell.wordIds??[]));
  if(cellIds.length!==claimed.size||new Set(cellIds).size!==cellIds.length||cellIds.some(id=>!claimed.has(id)))return false;
  // Complete, independently witnessed paragraphs can be distributed over
  // many aligned rows. Require every line to belong to exactly one cell,
  // every paragraph to be complete, and each lane's paragraph sequence to
  // remain contiguous and in its original line order. A multiline cell,
  // sparse cell or conflicting owner does not establish this evidence.
  if([...a,...b].some(id=>!byId.get(id!)?.wordIds?.every(w=>claimed.has(w))))return false;
  for(const [column,lane] of [left,right].entries()){
   const encountered=new Set<string>();
   let previous:string|undefined, offset=0;
   for(const row of table.rows){
    const ids=row.cells[column].wordIds??[];
    if(!ids.length)return false;
    const word=words.get(ids[0])?.[0],owner=word?.blockId,lineId=word?.lineId;
    if(!owner||!lane.has(owner)||!lineId||ids.some(id=>words.get(id)?.[0]?.blockId!==owner||words.get(id)?.[0]?.lineId!==lineId))return false;
    const line=lines.get(lineId)?.[0],block=byId.get(owner);
    if(!line||line.wordIds.length!==ids.length||ids.some((id,i)=>id!==line.wordIds[i]))return false;
    if(owner!==previous){
     if(encountered.has(owner)||(previous!==undefined&&offset!==byId.get(previous)?.lineIds?.length))return false;
     encountered.add(owner);previous=owner;offset=0;
    }
    if(block?.lineIds?.[offset]!==lineId)return false;
    offset++;
   }
   if(previous===undefined||offset!==byId.get(previous)?.lineIds?.length)return false;
  }
  return true;
 };
}
