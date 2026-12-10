/** Shared, runtime-only LRU for derived native page evidence. Identity is an
 * immutable PDF.js page proxy plus exact extraction variant, never page number.
 * Cache estimates are payload accounting, not claimed JS heap measurements.
 * Oversized results remain available to the requesting operation; only
 * optional retention is skipped. No new document admission restriction.
 */
export interface NativeEvidenceBudget {
  maxEntries:number;
  maxItems:number;
  maxChars:number;
  maxEstimatedBytes:number;
}
export type NativeEvidenceWeight = { items:number; chars:number; estimatedBytes:number };
export const INITIAL_NATIVE_EVIDENCE_BUDGET:Readonly<NativeEvidenceBudget>=Object.freeze({
  maxEntries:24,maxItems:24_000,maxChars:1_000_000,maxEstimatedBytes:32*1024*1024,
});
const storageKey='docplane.native-evidence-budget.v1';
const keys=Object.keys(INITIAL_NATIVE_EVIDENCE_BUDGET) as Array<keyof NativeEvidenceBudget>;
function validBudget(value:unknown):value is NativeEvidenceBudget {
  if(!value||typeof value!=='object')return false;
  const b=value as NativeEvidenceBudget;
  return keys.every(key=>Number.isSafeInteger(b[key])&&b[key]>=0);
}
function loadBudget():NativeEvidenceBudget {
  try {
    const value:unknown=JSON.parse(globalThis.localStorage?.getItem(storageKey)??'null');
    if(validBudget(value))return {...value};
  }catch{/* Browser storage may be unavailable. */}
  return {...INITIAL_NATIVE_EVIDENCE_BUDGET};
}
let budget=loadBudget();
type Entry={value:unknown;weight:NativeEvidenceWeight};
const tokens=new WeakMap<object,Map<string,object>>();
const recent=new Map<object,Entry>();
let totals:NativeEvidenceWeight={items:0,chars:0,estimatedBytes:0};
let hits=0,misses=0,evictions=0,oversize=0;

function tokenFor(page:object,variant:string):object {
  let variants=tokens.get(page);
  if(!variants){variants=new Map();tokens.set(page,variants);}
  let token=variants.get(variant);
  if(!token){token={};variants.set(variant,token);}
  return token;
}
function add(weight:NativeEvidenceWeight,factor:number){
  totals={items:totals.items+factor*weight.items,chars:totals.chars+factor*weight.chars,
    estimatedBytes:totals.estimatedBytes+factor*weight.estimatedBytes};
}
function remove(token:object){
  const e=recent.get(token);
  if(e){recent.delete(token);add(e.weight,-1);}
}
function fits(extra:NativeEvidenceWeight,entries:number){
  return recent.size+entries<=budget.maxEntries&&totals.items+extra.items<=budget.maxItems
    &&totals.chars+extra.chars<=budget.maxChars&&totals.estimatedBytes+extra.estimatedBytes<=budget.maxEstimatedBytes;
}
function trim(extra:NativeEvidenceWeight,entries:number){
  while(!fits(extra,entries)){
    const first=recent.keys().next();
    if(first.done)break;
    remove(first.value);evictions++;
  }
}
export function getNativeEvidenceBudget():NativeEvidenceBudget{return {...budget};}
export function setNativeEvidenceBudget(next:NativeEvidenceBudget):void{
  if(!validBudget(next))throw new RangeError('Evidence cache limits must be nonnegative safe integers.');
  budget={...next};
  trim({items:0,chars:0,estimatedBytes:0},0);
  try{globalThis.localStorage?.setItem(storageKey,JSON.stringify(budget));}catch{/* Session-only preference. */}
}
export function getNativeEvidenceDiagnostics(){
  return {entries:recent.size,...totals,hits,misses,evictions,oversize};
}
export function clearNativeEvidenceCache(){
  recent.clear();totals={items:0,chars:0,estimatedBytes:0};
}
/** Check eligibility without recording an artificial cache hit or changing LRU order. */
export function hasCachedNativeEvidence(page:object,variant:string):boolean{
 const token=tokens.get(page)?.get(variant);return token!==undefined&&recent.has(token);
}
export function getCachedNativeEvidence<T>(page:object,variant:string):T|undefined{
  const token=tokens.get(page)?.get(variant),entry=token?recent.get(token):undefined;
  if(!entry||!token){misses++;return;}
  hits++;recent.delete(token);recent.set(token,entry);
  return entry.value as T;
}
export function rememberNativeEvidence<T>(page:object,variant:string,value:T,weight:NativeEvidenceWeight):void{
  if(!budget.maxEntries||weight.items>budget.maxItems||weight.chars>budget.maxChars
    ||weight.estimatedBytes>budget.maxEstimatedBytes){oversize++;return;}
  const token=tokenFor(page,variant);
  remove(token);trim(weight,1);
  if(!fits(weight,1)){oversize++;return;}
  recent.set(token,{value,weight});add(weight,1);
}
