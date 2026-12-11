import type {OcrPageResult,OcrWord,PdfRect} from './types';
import {resolveOcrSourcePageIndex} from './ocrPageSourceIndex';

/** References to the original physical PDF, not a second stored text layer.
 * The document fingerprint/revision is owned by OcrDocumentResult/coverage.
 * No concealed strings enter this ledger or the visible export projection. */
export interface NativeStoredReadingReference {
 sourcePageIndex:number;
 sourcePageId?:OcrPageResult['pageId'];
 blockId:string;
 cellId?:string;
 ownerRect:PdfRect;
 sourceRunIds:string[];
 suppressedRunIds:string[];
 runRects:{runId:string;bbox:PdfRect}[];
}

/** Ambiguous or foreign word identities cannot establish suppression evidence. */
export function indexNativeReadingWords(page:OcrPageResult):Map<string,OcrWord>{
 const index=resolveOcrSourcePageIndex(page,-1);
 const words=new Map<string,OcrWord>(),ambiguous=new Set<string>();
 for(const word of page.words??[]){
  if(ambiguous.has(word.id))continue;
  if(words.has(word.id)){words.delete(word.id);ambiguous.add(word.id);continue;}
  if(index<0||word.pageIndex!==index||(page.pageId&&word.pageId&&page.pageId!==word.pageId)){
   ambiguous.add(word.id);continue;
  }
  words.set(word.id,word);
 }
 return words;
}

export function captureNativeStoredReadingReference(
 page:OcrPageResult,blockId:string,ownerRect:PdfRect,
 sourceRunIds:readonly string[],suppressedRunIds:readonly string[],
 words:ReadonlyMap<string,OcrWord>,cellId?:string,
):NativeStoredReadingReference|undefined{
 const sourcePageIndex=resolveOcrSourcePageIndex(page,-1);
 if(sourcePageIndex<0||!suppressedRunIds.length)return;
 const sourceIds=new Set(sourceRunIds);
 if(suppressedRunIds.some(id=>!sourceIds.has(id)||!words.has(id)))return;
 return {sourcePageIndex,...(page.pageId?{sourcePageId:page.pageId}:{}),blockId,
  ...(cellId!==undefined?{cellId}:{}),ownerRect:{...ownerRect},
  sourceRunIds:[...sourceRunIds],suppressedRunIds:[...new Set(suppressedRunIds)],
  runRects:[...sourceIds].flatMap(id=>{
   const word=words.get(id);return word?[{runId:id,bbox:{...word.bbox}}]:[];
  })};
}

/** Preserve conflicting observations separately and make repeated passes idempotent. */
export function appendNativeStoredReadingReferences(
 existing:readonly NativeStoredReadingReference[]|undefined,
 incoming:readonly NativeStoredReadingReference[],
):NativeStoredReadingReference[]|undefined{
 if(!incoming.length)return existing?[...existing]:undefined;
 const entries=[...(existing??[])],keys=new Set(entries.map(entry=>JSON.stringify(entry)));
 for(const entry of incoming){
  const key=JSON.stringify(entry);
  if(!keys.has(key)){keys.add(key);entries.push(entry);}
 }
 return entries;
}

const rect=(v:unknown):v is PdfRect=>!!v&&typeof v==='object'&&
 ['x','y','width','height'].every(k=>typeof (v as Record<string,unknown>)[k]==='number'&&Number.isFinite((v as Record<string,number>)[k]));
const strings=(v:unknown):v is string[]=>Array.isArray(v)&&v.every(x=>typeof x==='string');
/** Clone only reference fields on project restore; malformed optional legacy
 * evidence never prevents opening the original document. */
export function cloneNativeStoredReadingReferences(value:unknown):NativeStoredReadingReference[]|undefined{
 if(!Array.isArray(value))return;
 return value.flatMap(v=>{
  if(!v||!Number.isSafeInteger(v.sourcePageIndex)||v.sourcePageIndex<0||typeof v.blockId!=='string'||
   !rect(v.ownerRect)||!strings(v.sourceRunIds)||!strings(v.suppressedRunIds)||
   !Array.isArray(v.runRects)||!v.runRects.every((r:unknown)=>!!r&&typeof r==='object'&&typeof (r as {runId?:unknown}).runId==='string'&&rect((r as {bbox?:unknown}).bbox)))return [];
  const copyRect=(r:PdfRect)=>({x:r.x,y:r.y,width:r.width,height:r.height});
  return [{sourcePageIndex:v.sourcePageIndex,...(typeof v.sourcePageId==='string'?{sourcePageId:v.sourcePageId as OcrPageResult['pageId']}:{}),
   blockId:v.blockId,...(typeof v.cellId==='string'?{cellId:v.cellId}:{}),ownerRect:copyRect(v.ownerRect),
   sourceRunIds:[...v.sourceRunIds],suppressedRunIds:[...v.suppressedRunIds],
   runRects:v.runRects.map((r:{runId:string;bbox:PdfRect})=>({runId:r.runId,bbox:copyRect(r.bbox)}))}];
 });
}
