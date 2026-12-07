import {raceWithAbort,throwIfAborted} from '@/core/cancellation/operationCancellation';
import type {CalloutOps,CalloutWriteRequest,CalloutWriteResponse,WorkflowPdfOperation} from './calloutWriteProtocol';
import {DonorResourceSender} from './donorResourceTransport';
export class WorkflowPdfOperationError extends Error{}
/** A serial worker owned by a single macro execution. Never transfer the
 * caller's authoritative PDF buffer. Candidate ownership is reference-based. */
export class WorkflowCalloutWriter{
  private worker?:Worker;
  private last?:Uint8Array;
  private lastId=0;
  private nextId=0;
  private pendingReject?:(error:Error)=>void;
  private closed=false;
  private readonly donors=new DonorResourceSender();
  async write(source:Uint8Array,ops:CalloutOps,serialization:'full'|'incremental',signal?:AbortSignal){return this.mutate(source,{kind:'callouts',ops,serialization},signal);}
  async mutate(source:Uint8Array,operation:WorkflowPdfOperation,signal?:AbortSignal){
    throwIfAborted(signal,'PDF mutation worker');
    if(this.closed)throw Error('PDF mutation worker closed.');
    if(this.pendingReject)throw Error('PDF mutation worker already busy.');
    const worker=this.worker??=new Worker(new URL('./calloutWrite.worker.ts',import.meta.url),{type:'module'});
    const id=++this.nextId;
    const copy=this.last===source?undefined:source.slice();
    const encoded=this.donors.encode(operation);
    const request:CalloutWriteRequest={id,source:copy,sourceId:this.lastId,...encoded};
    const pending=new Promise<CalloutWriteResponse>((resolve,reject)=>{
      this.pendingReject=reject;
      worker.onmessage=(event:MessageEvent<CalloutWriteResponse>)=>{if(event.data.id===id)resolve(event.data);};
      worker.onerror=event=>reject(Error(event.message||'PDF mutation worker unavailable.'));
      worker.onmessageerror=()=>reject(Error('PDF mutation worker response unavailable.'));
      try{worker.postMessage(request,copy?[copy.buffer as ArrayBuffer]:[]);}catch(error){reject(error);}
    });
    try{
      const response=await raceWithAbort(pending,signal,'PDF mutation worker',()=>this.reset());
      if('error' in response){const error=new WorkflowPdfOperationError(response.error);error.name=response.errorName??'WorkflowPdfOperationError';throw error;}
      this.donors.acknowledge(response.retainedDonorIds);
      let bytes=response.bytes;
      if(response.append){bytes=new Uint8Array(source.length+response.bytes.length);bytes.set(source);bytes.set(response.bytes,source.length);}
      if(!response.detached){this.last=bytes;this.lastId=id;}
      else if(copy){this.last=source;this.lastId=id;}
      return {bytes,incremental:response.incremental??response.append,pageCount:response.pageCount,rotationBases:response.rotationBases,warnings:response.warnings};
    }catch(error){this.reset();throw error;}
    finally{this.pendingReject=undefined;}
  }
  reset(){const reject=this.pendingReject;this.pendingReject=undefined;this.worker?.terminate();this.worker=undefined;this.last=undefined;this.lastId=0;this.donors.reset();reject?.(Error('PDF mutation worker retired.'));}
  dispose(){this.closed=true;this.reset();}
}
