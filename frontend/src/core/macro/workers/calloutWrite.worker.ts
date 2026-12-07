import {RetainedWorkflowPdfSession} from './retainedPdfSession';
import {exactPrefix,type CalloutWriteRequest,type CalloutWriteResponse} from './calloutWriteProtocol';
const scope=self as unknown as {onmessage:(event:MessageEvent<CalloutWriteRequest>)=>void;postMessage:(message:CalloutWriteResponse,transfer:Transferable[])=>void};
const session=new RetainedWorkflowPdfSession();
let retained:Uint8Array|undefined;
let retainedId=0;
scope.onmessage=async ({data:request})=>{
  try{
    const source=request.source??(retainedId===request.sourceId?retained:undefined);
    if(!source)throw Error('PDF worker source revision unavailable.');
    const result=await session.execute(source,request.operation);
    const detached=request.operation.kind==='extract';
    const incremental=request.operation.kind==='callouts'?request.operation.serialization==='incremental':request.operation.checkpointMode==='incremental';
    const append=!detached&&incremental&&exactPrefix(source,result.bytes);
    if(!detached){retained=result.bytes;retainedId=request.id;}
    else if(request.source){retained=source;retainedId=request.id;}
    const bytes=append?result.bytes.slice(source.length):result.bytes.slice();
    scope.postMessage({id:request.id,bytes,append,pageCount:result.pageCount,detached,warnings:result.warnings},[bytes.buffer as ArrayBuffer]);
  }catch(error){session.reset();retained=undefined;retainedId=0;scope.postMessage({id:request.id,error:error instanceof Error?error.message:String(error),errorName:error instanceof Error?error.name:undefined},[]);}
};
