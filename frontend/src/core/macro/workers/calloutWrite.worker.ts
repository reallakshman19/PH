import {PdfEditAdapter} from '@/adapters/pdf-edit/PdfEditAdapter';
import {exactPrefix,type CalloutWriteRequest,type CalloutWriteResponse} from './calloutWriteProtocol';
const scope=self as unknown as {onmessage:(event:MessageEvent<CalloutWriteRequest>)=>void;postMessage:(message:CalloutWriteResponse,transfer:Transferable[])=>void};
let retained:Uint8Array|undefined;
let retainedId=0;
scope.onmessage=async ({data:request})=>{
  try{
    const source=request.source??(retainedId===request.sourceId?retained:undefined);
    if(!source)throw Error('PDF worker source revision unavailable.');
    const next=await PdfEditAdapter.drawProfessionalCallouts(source,request.ops,undefined,request.serialization);
    const append=request.serialization==='incremental'&&exactPrefix(source,next);
    // Keep the candidate in the worker; transfer only the appended delta when
    // possible. A rejected candidate is replaced by the next explicit source.
    retained=next;retainedId=request.id;
    const bytes=append?next.slice(source.length):next.slice();
    scope.postMessage({id:request.id,bytes,append},[bytes.buffer as ArrayBuffer]);
  }catch(error){scope.postMessage({id:request.id,error:String(error)},[]);}
};
