/** Shared leases cover draft lifetimes and resource I/O. Cleanup is an
 * explicit exclusive operation, not a prerequisite for editing or execution. */
const LOCK='pdfhub:workflow-input-assets:v1';
function manager():LockManager|undefined{return typeof navigator==='undefined'?undefined:navigator.locks;}
export async function withWorkflowAssetLease<T>(work:()=>Promise<T>):Promise<T>{
  const locks=manager();
  return locks?locks.request(LOCK,{mode:'shared'},work):work();
}
export function holdWorkflowDraftLease():()=>void{
  const locks=manager();
  if(!locks)return()=>undefined;
  const abort=new AbortController();
  let release:()=>void=()=>undefined;
  const held=new Promise<void>(resolve=>{release=resolve;});
  void locks.request(LOCK,{mode:'shared',signal:abort.signal},async()=>{await held;}).catch(()=>undefined);
  return()=>{release();abort.abort();};
}
export async function withExclusiveAssetCleanup<T>(work:()=>Promise<T>):Promise<{value?:T;warning?:string}>{
  const locks=manager();
  if(!locks)return {warning:'Cross-tab ownership is unavailable in this browser. Persistent assets retained.'};
  return locks.request(LOCK,{mode:'exclusive',ifAvailable:true},async lock=>{
    if(!lock)return {warning:'A workflow editor or resource operation is active in this or another tab. Persistent assets retained.'};
    return {value:await work()};
  });
}
