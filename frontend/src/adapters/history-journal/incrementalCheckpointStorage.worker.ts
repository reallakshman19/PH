import {splitHistoryManifest,joinHistoryManifest} from './incrementalCheckpointStorage';
import type {ManifestCodecRequest,ManifestCodecResponse} from './incrementalCheckpointStorageClient';
self.onmessage=(event:MessageEvent<ManifestCodecRequest>)=>{
  let response:ManifestCodecResponse;
  try{
    const request=event.data;
    response={result:request.kind==='encode'?splitHistoryManifest(request.manifest):joinHistoryManifest(request.header,request.payloads)};
  }catch(cause){response={error:cause instanceof Error?cause.message:String(cause)};}
  self.postMessage(response);
};
