import {describe,it,expect,vi} from 'vitest';
import {readNativePageResource} from './nativePageRead';
describe('shared native page reads',()=>{
  it('coalesces concurrent reads without sharing cancellation or retaining settled resources',async()=>{
    const page={},controller=new AbortController();
    let resolve!:(n:number)=>void;
    const read=vi.fn(()=>new Promise<number>(r=>{resolve=r;}));
    const a=readNativePageResource(page,'operators:default',read,controller.signal);
    const b=readNativePageResource(page,'operators:default',read);
    await Promise.resolve();expect(read).toHaveBeenCalledTimes(1);
    controller.abort();await expect(a).rejects.toBeDefined();
    resolve(42);await expect(b).resolves.toBe(42);
    await expect(readNativePageResource(page,'operators:default',async()=>43)).resolves.toBe(43);
  });
  it('keeps extraction options separate and retries failed reads',async()=>{
    const page={};
    await expect(readNativePageResource(page,'text:raw',async()=>{throw new Error('read failed');})).rejects.toThrow('read failed');
    await expect(readNativePageResource(page,'text:raw',async()=>1)).resolves.toBe(1);
    await expect(readNativePageResource(page,'text:normalized',async()=>2)).resolves.toBe(2);
  });
});
