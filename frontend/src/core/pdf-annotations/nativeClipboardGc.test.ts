import {describe,it,expect,vi,afterEach} from 'vitest';
import {collectUnreferencedNativeClipboardSources,setNativeResourceReferenceScope,withNativeResourceOperation} from './nativeClipboardSource';

describe('native resource storage maintenance',()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it('never scans or deletes when another resource-using tab holds ownership',async()=>{
    const roots=vi.fn(async()=>new Set<string>());
    vi.stubGlobal('navigator',{locks:{request:async(_name:string,_options:unknown,callback:(lock:null)=>unknown)=>callback(null)}});
    const result=await collectUnreferencedNativeClipboardSources(roots);
    expect(result.removed).toEqual([]);expect(result.warnings).toHaveLength(1);expect(roots).not.toHaveBeenCalled();
  });
  it('retains persistent resources when a root inventory cannot be established',async()=>{
    const removeEntry=vi.fn();
    vi.stubGlobal('navigator',{locks:{request:async(_name:string,_options:unknown,callback:(lock:object)=>unknown)=>callback({})},
      storage:{getDirectory:async()=>({getDirectoryHandle:async()=>({entries:async function*(){},removeEntry})})}});
    const result=await collectUnreferencedNativeClipboardSources(async()=>{throw new Error('sidecar unavailable');});
    expect(result.removed).toEqual([]);expect(result.warnings.join(' ')).toContain('sidecar unavailable');expect(removeEntry).not.toHaveBeenCalled();
  });
  it('deletes only old unreferenced resources during exclusive maintenance',async()=>{
    const root='a'.repeat(64),orphan='b'.repeat(64),recent='c'.repeat(64);
    const files=new Map([[root,{size:100,lastModified:1}],[orphan,{size:200,lastModified:1}],[recent,{size:300,lastModified:1000}]]);
    const handle=(id:string)=>({kind:'file',getFile:async()=>files.get(id)});
    const removeEntry=vi.fn(async(name:string)=>{files.delete(name.slice(0,-4));});
    const dir={entries:async function*(){for(const id of files.keys())yield [id+'.pdf',handle(id)];},getFileHandle:async(name:string)=>handle(name.slice(0,-4)),removeEntry};
    vi.stubGlobal('navigator',{locks:{request:async(_name:string,_options:unknown,callback:(lock:object)=>unknown)=>callback({})},
      storage:{getDirectory:async()=>({getDirectoryHandle:async()=>dir})}});
    const result=await collectUnreferencedNativeClipboardSources(async()=>new Set([root]),{now:1001,minAgeMs:100});
    expect(result.removed).toEqual([orphan]);expect(result.reclaimedBytes).toBe(200);
    expect(files.has(root)).toBe(true);expect(files.has(recent)).toBe(true);
  });
});

describe('reference-scoped native ownership',()=>{
  afterEach(()=>{setNativeResourceReferenceScope('test-live',false);vi.unstubAllGlobals();});
  it('releases the shared lease only after the last live scope and operation end',async()=>{
    let shared=0;
    vi.stubGlobal('navigator',{locks:{request:async(_name:string,options:{mode:string},callback:(lock:object|null)=>Promise<unknown>)=>{
      if(options.mode==='shared'){shared++;try{return await callback({});}finally{shared--;}}
      return callback(shared?null:{});
    }}});
    setNativeResourceReferenceScope('test-live',true);
    let resume!:()=>void;
    const started=withNativeResourceOperation(()=>new Promise<void>(resolve=>{resume=resolve;}));
    await Promise.resolve();
    expect(shared).toBe(1);
    setNativeResourceReferenceScope('test-live',false);
    expect(shared).toBe(1);
    const roots=vi.fn(async()=>new Set<string>());
    expect((await collectUnreferencedNativeClipboardSources(roots)).warnings).not.toHaveLength(0);
    expect(roots).not.toHaveBeenCalled();
    resume();await started;await Promise.resolve();
    expect(shared).toBe(0);
  });
});
