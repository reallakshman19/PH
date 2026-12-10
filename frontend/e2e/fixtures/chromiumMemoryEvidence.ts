import type {Browser} from '@playwright/test';
import {readFile} from 'node:fs/promises';
export interface ChromiumProcessReading {id:number;type:string;rssBytes?:number;pssBytes?:number}
export interface ChromiumMemoryReading {elapsedMs:number;processes:ChromiumProcessReading[];workerTargets:number;aggregatePssBytes?:number;aggregateRssBytes?:number;sampleMs:number}
const kb=(text:string,key:string)=>{const value=text.match(new RegExp('^'+key+':\\s+(\\d+)\\s+kB','m'))?.[1];return value===undefined?undefined:Number(value)*1024;};
/** Linux process accounting from actual Chromium PIDs. PSS avoids counting
 * shared resident pages repeatedly. A worker target can share its renderer
 * process, so these readings are not per-worker JS heaps. */
export async function chromiumMemoryEvidence(browser:Browser,start:number){
 const cdp=await browser.newBrowserCDPSession();
 const samples:ChromiumMemoryReading[]=[];let sampling:Promise<void>|undefined;
 const sample=()=>{
  if(sampling)return sampling;
  sampling=(async()=>{
   const began=Date.now();
   const [{processInfo},{targetInfos}]=await Promise.all([cdp.send('SystemInfo.getProcessInfo'),cdp.send('Target.getTargets')]);
   const processes=await Promise.all(processInfo.map(async ({id,type}):Promise<ChromiumProcessReading>=>{
    let rssBytes:number|undefined,pssBytes:number|undefined;
    try{const text=await readFile('/proc/'+id+'/smaps_rollup','utf8');rssBytes=kb(text,'Rss');pssBytes=kb(text,'Pss');}
    catch{try{rssBytes=kb(await readFile('/proc/'+id+'/status','utf8'),'VmRSS');}catch{/* process retired or host unavailable */}}
    return {id,type,rssBytes,pssBytes};
   }));
   const sum=(key:'rssBytes'|'pssBytes')=>processes.length&&processes.every(p=>p[key]!==undefined)?processes.reduce((n,p)=>n+p[key]!,0):undefined;
   samples.push({elapsedMs:Date.now()-start,processes,workerTargets:targetInfos.filter(t=>['worker','shared_worker','service_worker'].includes(t.type)).length,
    aggregatePssBytes:sum('pssBytes'),aggregateRssBytes:sum('rssBytes'),sampleMs:Date.now()-began});
  })().catch(()=>undefined).finally(()=>{sampling=undefined;});
  return sampling;
 };
 return {samples,sample,close:async()=>{if(sampling)await sampling;await cdp.detach().catch(()=>undefined);}};
}
