import {afterEach,describe,expect,it,vi} from 'vitest';
import {ReconstructionWorkerPool} from './workerClient';
import type {ReconstructionRequest} from './worker';
import type {RegionResult} from './contracts';

const request={} as ReconstructionRequest;
const result={notes:['result']} as unknown as RegionResult;
class TestWorker{
  onmessage:Worker['onmessage']=null;
  onerror:Worker['onerror']=null;
  onmessageerror:Worker['onmessageerror']=null;
  terminate=vi.fn();
  postMessage=vi.fn();
  reply(){this.onmessage?.call(this as unknown as Worker,{data:{result}} as MessageEvent);}
}
function setup(){
  const workers:TestWorker[]=[];
  const factory=vi.fn(()=>{const w=new TestWorker();workers.push(w);return w as unknown as Worker;});
  const recovery=vi.fn(async()=>result);
  return {pool:new ReconstructionWorkerPool(factory,recovery,100,2),workers,factory,recovery};
}
afterEach(()=>{vi.useRealTimers();});
describe('Canvas V3 reconstruction worker ownership',()=>{
  it('starts lazily, reuses a completed worker and retires idle resources',async()=>{
    vi.useFakeTimers();
    const {pool,workers,factory}=setup();
    expect(factory).not.toHaveBeenCalled();
    const first=pool.run(request);workers[0].reply();expect(await first).toBe(result);
    const second=pool.run(request);workers[0].reply();expect(await second).toBe(result);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(workers[0].postMessage).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(100);expect(workers[0].terminate).toHaveBeenCalledTimes(1);
  });
  it('isolates simultaneous jobs and does not recycle an aborted lease',async()=>{
    vi.useFakeTimers();
    const {pool,workers,recovery}=setup();
    const cancel=new AbortController();
    const first=pool.run(request,cancel.signal),second=pool.run(request);
    const rejected=expect(first).rejects.toMatchObject({name:'AbortError'});
    cancel.abort();await rejected;
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    expect(recovery).not.toHaveBeenCalled();
    workers[1].reply();await second;
    const third=pool.run(request);workers[1].reply();await third;
    expect(workers).toHaveLength(2);
    vi.advanceTimersByTime(100);
  });
  it('retires a failed worker and executes the real recovery boundary once',async()=>{
    vi.useFakeTimers();
    const {pool,workers,recovery}=setup();
    const first=pool.run(request);
    workers[0].onerror?.call(workers[0] as unknown as Worker,new ErrorEvent('error'));
    expect(await first).toBe(result);
    expect(recovery).toHaveBeenCalledTimes(1);
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    const second=pool.run(request);workers[1].reply();await second;
    vi.advanceTimersByTime(100);
  });
});
