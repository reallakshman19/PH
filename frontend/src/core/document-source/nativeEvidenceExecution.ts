import { OperationCancelledError, throwIfAborted } from '../cancellation/operationCancellation';
export type NativeEvidencePriority='interactive'|'requested'|'background';
export interface NativeExecutionSettings { concurrency:number; timeoutMs:number }
export const INITIAL_NATIVE_EXECUTION_SETTINGS:Readonly<NativeExecutionSettings>=Object.freeze({
  concurrency:Math.max(1,Math.min(4,(globalThis.navigator?.hardwareConcurrency??2)-1)),timeoutMs:30_000,
});
const storageKey='docplane.native-evidence-execution.v1';
function valid(s:unknown):s is NativeExecutionSettings{
  if(!s||typeof s!=='object')return false;
  const v=s as NativeExecutionSettings;
  return Number.isSafeInteger(v.concurrency)&&v.concurrency>=1&&Number.isSafeInteger(v.timeoutMs)&&v.timeoutMs>=1&&v.timeoutMs<=2_147_483_647;
}
function load(){
  try{const v:unknown=JSON.parse(globalThis.localStorage?.getItem(storageKey)??'null');if(valid(v))return v;}catch{/* Storage unavailable. */}
  return {...INITIAL_NATIVE_EXECUTION_SETTINGS};
}
let settings=load();
export function getNativeExecutionSettings(){return {...settings};}
const rank:Record<NativeEvidencePriority,number>={interactive:0,requested:1,background:2};
type Subscriber={resolve:(value:unknown)=>void;reject:(reason:unknown)=>void;signal:AbortSignal;abort:()=>void};
type Job={key:string;bucket:Map<string,Job>;priority:NativeEvidencePriority;order:number;
 controller:AbortController;run:(signal:AbortSignal)=>Promise<unknown>;subscribers:Set<Subscriber>;active:boolean};
/** One job per page/variant; cancellation belongs to a subscriber. Last
 * subscriber cancels queued or active work, without prematurely freeing slots. */
class NativeEvidenceExecution {
 private pages=new WeakMap<object,Map<string,Job>>();
 private queue:Job[]=[];
 private active=0;private sequence=0;private started=0;private abandoned=0;private completed=0;private peak=0;
 diagnostics(){return {active:this.active,queued:this.queue.length,started:this.started,abandoned:this.abandoned,completed:this.completed,peakActive:this.peak};}
 read<T>(page:object,key:string,priority:NativeEvidencePriority,run:(signal:AbortSignal)=>Promise<T>,signal:AbortSignal):Promise<T>{
  throwIfAborted(signal,key);
  let bucket=this.pages.get(page);if(!bucket){bucket=new Map();this.pages.set(page,bucket);}
  let job=bucket.get(key);
  if(!job){job={key,bucket,priority,order:this.sequence++,controller:new AbortController(),run,subscribers:new Set(),active:false};
    bucket.set(key,job);this.queue.push(job);
  }else if(rank[priority]<rank[job.priority])job.priority=priority;
  const current=job;
  const result=new Promise<T>((resolve,reject)=>{
    const subscriber:Subscriber={resolve:value=>resolve(value as T),reject,signal,abort:()=>{
      signal.removeEventListener('abort',subscriber.abort);current.subscribers.delete(subscriber);
      reject(new OperationCancelledError(key,signal.reason));
      if(!current.subscribers.size){
        this.unlink(current);if(!current.active)this.queue=this.queue.filter(j=>j!==current);
        this.abandoned++;current.controller.abort(signal.reason);this.pump();
      }
    }};
    current.subscribers.add(subscriber);signal.addEventListener('abort',subscriber.abort,{once:true});
    if(signal.aborted)subscriber.abort();
  });
  this.pump();return result;
 }
 private unlink(job:Job){if(job.bucket.get(job.key)===job)job.bucket.delete(job.key);}
 private settle(job:Job,ok:boolean,value:unknown){
  this.unlink(job);
  for(const s of job.subscribers){s.signal.removeEventListener('abort',s.abort);if(ok)s.resolve(value);else s.reject(value);}
  job.subscribers.clear();this.active--;this.completed++;this.pump();
 }
 pump(){
  while(this.active<settings.concurrency&&this.queue.length){
    this.queue.sort((a,b)=>rank[a.priority]-rank[b.priority]||a.order-b.order);
    const job=this.queue.shift()!;
    if(job.controller.signal.aborted||!job.subscribers.size){this.unlink(job);continue;}
    job.active=true;this.active++;this.started++;this.peak=Math.max(this.peak,this.active);
    void Promise.resolve().then(()=>{throwIfAborted(job.controller.signal,job.key);return job.run(job.controller.signal);})
      .then(value=>this.settle(job,true,value),error=>this.settle(job,false,error));
  }
 }
}
export const nativeEvidenceExecution=new NativeEvidenceExecution();
export function setNativeExecutionSettings(next:NativeExecutionSettings){
 if(!valid(next))throw new RangeError('Concurrency and timeout must be positive integers within the browser timer range.');
 settings={...next};try{globalThis.localStorage?.setItem(storageKey,JSON.stringify(settings));}catch{/* Session-only. */}
 nativeEvidenceExecution.pump();
}
