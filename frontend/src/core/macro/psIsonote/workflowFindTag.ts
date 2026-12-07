import { parseDelimited } from '../../../../packages/table-pro/src/formats.js';
import type { PageSelector } from '../types';
import type { OcrProfileId } from '@/core/ocr/ocrProfiles';
import type { PsIsonoteMapping } from './psIsonoteTable';
import type { PsIsonoteRecipeOptions } from './psIsonoteRecipe';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';

export interface FindTagRow { find:string; label:string; note:string }
export type FindTagRecognitionMode='native'|'auto'|'mixed'|'ocr';
export interface FindTagOcrOptions {
  profile?:OcrProfileId;
  scale?:number;
  maxCanvasPixels?:number;
  minimumConfidence?:number;
  retry?:'none'|'low-quality-scan';
  languages?:string[];
  cachePages?:number;
  cacheBytes?:number;
  reuseWorker?:boolean;
  cleanup?:'none'|'contrast'|'sauvola';
}
export function resolveFindTagOcrOptions(input:FindTagOcrOptions={}):Required<FindTagOcrOptions>{
  const positive=(value:number|undefined,fallback:number)=>typeof value==='number'&&Number.isFinite(value)&&value>0?value:fallback;
  return {profile:input.profile??'engineering-drawing',scale:positive(input.scale,2),maxCanvasPixels:Math.floor(positive(input.maxCanvasPixels,16_000_000)),minimumConfidence:Math.max(0,Math.min(1,Number.isFinite(input.minimumConfidence)?input.minimumConfidence!:0)),retry:input.retry??'none',languages:input.languages?.filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim())??['eng'],cachePages:Math.max(0,Math.floor(Number.isFinite(input.cachePages)?input.cachePages!:16)),cacheBytes:Math.max(0,Math.floor(Number.isFinite(input.cacheBytes)?input.cacheBytes!:8_000_000)),reuseWorker:input.reuseWorker??true,cleanup:input.cleanup??'none'};
}
export interface FindTagConfig {
  selector:PageSelector;
  rows:FindTagRow[];
  source:'inline'|'resource';
  resourceId?:string;
  delimiter:','|'\t'|';'|'|';
  hasHeader:boolean;
  findColumn:number;
  labelColumn?:number;
  noteColumn:number;
  skipExisting:boolean;
  recognition:FindTagRecognitionMode;
  ocr?:FindTagOcrOptions;
  /** Maximum callouts per write group. Zero uses a single bulk write. */
  writeBatchSize?:number;
  /** Pages per scan/plan/write window. Zero scans the whole selection first. */
  scanBatchPages?:number;
  mutationMode?:'worker'|'main';
  workerRecovery?:'main'|'skip';
  serialization?:'incremental'|'full';
  layout:PsIsonoteRecipeOptions;
}
export const defaultFindTagConfig=():FindTagConfig=>({
  selector:{mode:'all'},rows:[{find:'',label:'',note:''}],source:'inline',delimiter:',',hasHeader:true,
  findColumn:0,labelColumn:1,noteColumn:2,skipExisting:true,recognition:'native',
  layout:{placement:'auto',noteWidth:220,fontSize:10,includeFamily:true},
});
export function readFindTagRows(text:string,config:FindTagConfig):FindTagRow[] {
  const matrix=parseDelimited(text.replace(/^\uFEFF/,''),config.delimiter);
  return matrix.slice(config.hasHeader?1:0).map(row=>({find:row[config.findColumn]??'',label:config.labelColumn===undefined?'':row[config.labelColumn]??'',note:row[config.noteColumn]??''}));
}
export function resolveFindTagMappings(config:FindTagConfig,files:Record<string,Uint8Array>={},signal?:AbortSignal){
  const rows=config.source==='resource'?(config.resourceId&&files[config.resourceId]?readFindTagRows(new TextDecoder().decode(files[config.resourceId]),config):undefined):config.rows;
  const warnings:string[]=[];
  if(!rows)return{mappings:[] as PsIsonoteMapping[],warnings:['Mapping source unavailable; rebind the CSV file.']};
  const byKey=new Map<string,PsIsonoteMapping>();
  rows.forEach((row,index)=>{
    throwIfAborted(signal,'Find and Tag mapping');
    const find=row.find.trim(),note=row.note.trim();
    if(!find||!note){if(find||note||row.label.trim())warnings.push('Row '+(index+1)+': Find and Callout are required.');return;}
    const key=find.replace(/[‐‑‒–—−]/g,'-').replace(/\s+/g,' ').toUpperCase();
    const prior=byKey.get(key);
    const family=row.label.trim()||undefined;
    if(prior){if(prior.isonote!==note||prior.family!==family)warnings.push('Row '+(index+1)+': conflicting duplicate Find value '+find+'; first mapping retained.');return;}
    byKey.set(key,{psNo:find,literalFind:true,isonote:note,family,sourceRow:index+1});
  });
  return {mappings:[...byKey.values()],warnings};
}
