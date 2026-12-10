import type {OcrPageResult} from '../ocr/types';
import {getCachedNativeEvidence,hasCachedNativeEvidence,rememberNativeEvidence} from './nativeEvidenceCache';
/** Immutable proxy plus extraction policy, same shared configurable LRU.
 * Store a serialized snapshot: consumers cannot mutate a later cache hit.
 * Do not retain unresolved/fallback table evidence as a completed structure. */
export function readCachedNativePageStructure(page:object,key:string):OcrPageResult|undefined{
 const value=getCachedNativeEvidence<string>(page,key);
 return value===undefined?undefined:JSON.parse(value) as OcrPageResult;
}
export function retainNativePageStructure(page:object,key:string,tableKey:string,result:OcrPageResult){
 if(!result.structureReadingOrder||result.status!=='success'||result.diagnostics?.length||!hasCachedNativeEvidence(page,tableKey))return;
 const items=result.blocks.length+(result.words?.length??0)+(result.lines?.length??0)+result.blocks.reduce((n,b)=>n+(b.rows??[]).reduce((m,r)=>m+r.cells.length,0)+(b.nativeTextRuns?.length??0),0);
 const json=JSON.stringify(result);
 rememberNativeEvidence(page,key,json,{items,chars:json.length,estimatedBytes:json.length*2+items*32});
}
