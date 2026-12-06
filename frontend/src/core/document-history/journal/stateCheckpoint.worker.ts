import {createHistoryStateCheckpointPayload,type HistoryCheckpointInput} from './stateCheckpoint';
import type {CheckpointWorkerResponse} from './stateCheckpointClient';

self.onmessage=(event:MessageEvent<HistoryCheckpointInput>)=>{
  let response:CheckpointWorkerResponse;
  try{response={result:createHistoryStateCheckpointPayload(event.data)};}
  catch(cause){response={error:cause instanceof Error?cause.message:String(cause)};}
  self.postMessage(response);
};
