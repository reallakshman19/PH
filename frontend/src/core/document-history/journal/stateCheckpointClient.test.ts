import {describe,it,expect} from 'vitest';
import {createHistoryCheckpointAsync,type CheckpointWorkerResponse} from './stateCheckpointClient';
import {createHistoryStateCheckpointPayload,type HistoryCheckpointInput} from './stateCheckpoint';
import type {HistoryState} from '../types';
const state:HistoryState={
  documentKey:'rev',pageCount:1,pageGraph:null,selectedPageIds:[],selectedPages:[1],currentPageId:null,currentPage:1,
  annotations:[],writer:{elements:[],selectedIds:[],activeId:null},
  ocr:{documentFingerprint:'rev',result:null,corrections:[],regions:[],selectedPageIndexes:[],reviewFocus:null},
  bytes:new Uint8Array([37,80,68,70]),
};
function fakeWorker(run:(input:HistoryCheckpointInput,worker:{onmessage?: (e:MessageEvent<CheckpointWorkerResponse>)=>void;onerror?:()=>void;terminate:()=>void})=>void){
  let terminated=false;
  const worker={onmessage:undefined as ((e:MessageEvent<CheckpointWorkerResponse>)=>void)|undefined,onerror:undefined as (()=>void)|undefined,
    terminate:()=>{terminated=true;},postMessage:(input:HistoryCheckpointInput)=>run(input,worker)};
  return {worker:worker as unknown as Worker,terminated:()=>terminated};
}
describe('history checkpoint worker',()=>{
  it('uses the identical checkpoint kernel without transferring PDF bytes',async()=>{
    const f=fakeWorker((input,worker)=>{
      expect(input).not.toHaveProperty('bytes');
      worker.onmessage?.({data:{result:createHistoryStateCheckpointPayload(input)}} as MessageEvent<CheckpointWorkerResponse>);
    });
    expect(await createHistoryCheckpointAsync(state,{minObjects:0,createWorker:()=>f.worker})).toEqual(createHistoryStateCheckpointPayload(state));
    expect(f.terminated()).toBe(true);
  });
  it('falls back to the canonical kernel on worker infrastructure failure',async()=>{
    const f=fakeWorker((_,worker)=>worker.onerror?.());
    expect(await createHistoryCheckpointAsync(state,{minObjects:0,createWorker:()=>f.worker})).toEqual(createHistoryStateCheckpointPayload(state));
    expect(f.terminated()).toBe(true);
  });
  it('does not publish a checkpoint when the worker reports a domain error',async()=>{
    const f=fakeWorker((_,worker)=>worker.onmessage?.({data:{error:'invalid checkpoint'}} as MessageEvent<CheckpointWorkerResponse>));
    await expect(createHistoryCheckpointAsync(state,{minObjects:0,createWorker:()=>f.worker})).rejects.toThrow('invalid checkpoint');
    expect(f.terminated()).toBe(true);
  });
});
