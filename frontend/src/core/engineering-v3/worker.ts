import {reconstructRegion} from './reconstruct';
import type {AcquiredRegion,RegionProfile,RegionResult} from './contracts';
export type ReconstructionRequest={acquired:AcquiredRegion;profile:RegionProfile};
export type ReconstructionResponse={result:RegionResult}|{error:string};
self.onmessage=(event:MessageEvent<ReconstructionRequest>)=>{
  let response:ReconstructionResponse;
  try{response={result:reconstructRegion(event.data.acquired,event.data.profile)};}
  catch(e){response={error:e instanceof Error?e.message:String(e)};}
  self.postMessage(response);
};
