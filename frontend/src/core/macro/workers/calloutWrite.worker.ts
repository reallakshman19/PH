import {RetainedWorkflowPdfSession} from './retainedPdfSession';
import {exactPrefix,requestsIncrementalCheckpoint,type CalloutWriteRequest,type CalloutWriteResponse} from './calloutWriteProtocol';
const scope=self as unknown as {onmessage:(event:MessageEvent<CalloutWriteRequest>)=>void;postMessage:(message:CalloutWriteResponse,transfer:Transferable[])=>void};
import {DonorResourceReceiver} from './donorResourceTransport';
const session=new RetainedWorkflowPdfSession();
const donors=new DonorResourceReceiver();
let retained:Uint8Array|undefined;
let retainedId=0;
scope.onmessage=async ({data:request})=>{
  try{
    const source=request.source??(retainedId===request.sourceId?retained:undefined);
    if(!source)throw Error('PDF worker source revision unavailable.');
    const operation=donors.decode(request.operation,request.donorResources);
    const result=await session.execute(source,operation);
    const detached=operation.kind==='extract';
    const incremental=requestsIncrementalCheckpoint(operation);
    const isIncremental=!detached&&incremental&&(result.incremental??exactPrefix(source,result.bytes));
    // The legacy consumer needs a contiguous Uint8Array. For large revisions
    // transfer a worker-side snapshot rather than synchronously concatenating
    // the entire PDF on the UI thread. Small deltas retain their compact path.
    const append=isIncremental&&result.bytes.byteLength<=4*1024*1024;
    if(!detached){retained=result.bytes;retainedId=request.id;}
    else if(request.source){retained=source;retainedId=request.id;}
    // A detached extraction is not the retained source. Its independent
    // exact backing buffer may be transferred directly, avoiding a redundant
    // full output allocation. A partial view or aliased source still copies.
    const output=result.bytes;
    const transferableDetached=detached&&output.buffer!==source.buffer&&output.byteOffset===0&&output.byteLength===output.buffer.byteLength&&output.buffer instanceof ArrayBuffer;
    const bytes=append?output.slice(source.length):transferableDetached?output:output.slice();
    scope.postMessage({id:request.id,bytes,append,incremental:isIncremental,pageCount:result.pageCount,rotationBases:result.rotationBases,detached,warnings:result.warnings,retainedDonorIds:donors.retainedIds()},[bytes.buffer as ArrayBuffer]);
  }catch(error){session.reset();donors.reset();retained=undefined;retainedId=0;scope.postMessage({id:request.id,error:error instanceof Error?error.message:String(error),errorName:error instanceof Error?error.name:undefined},[]);}
};
