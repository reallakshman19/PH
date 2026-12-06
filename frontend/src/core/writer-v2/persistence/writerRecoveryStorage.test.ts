import {afterEach,beforeEach,describe,it,expect} from 'vitest';
import {writerRecoveryStorage,type WriterRecoverySnapshot} from './writerRecoveryStorage';
const files=new Map<string,string>();
let failClose=false;
const oldStorage=Object.getOwnPropertyDescriptor(navigator,'storage');
const snapshot=(key:string,id:string):WriterRecoverySnapshot=>({
  version:1,documentFingerprint:key,baselineKnown:true,baseline:null,
  record:{documentFingerprint:key,schemaVersion:2,elements:[],updatedAt:'2026-01-01T00:00:00.000Z'},
  assets:[{id,documentFingerprint:key,kind:'image',mimeType:'image/png',dataUrl:'data:image/png;base64,AA==',
    createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-01T00:00:00.000Z'}],
});
describe('Writer independent recovery storage',()=>{
  beforeEach(()=>{
    files.clear();failClose=false;
    const dir={
      getFileHandle:async(name:string,options?:{create?:boolean})=>{
        if(!files.has(name)&&!options?.create)throw new DOMException('Missing','NotFoundError');
        if(!files.has(name))files.set(name,'');
        return {getFile:async()=>({size:files.get(name)!.length,text:async()=>files.get(name)!}),
          createWritable:async()=>{
            let staged='';
            return {write:async(value:string)=>{staged=value;},close:async()=>{
              if(failClose)throw new Error('disk failure');files.set(name,staged);
            },abort:async()=>undefined};
          }};
      },
      removeEntry:async(name:string)=>{files.delete(name);},
    };
    Object.defineProperty(navigator,'storage',{configurable:true,value:{getDirectory:async()=>({getDirectoryHandle:async()=>dir})}});
  });
  afterEach(()=>{
    if(oldStorage)Object.defineProperty(navigator,'storage',oldStorage);
    else Reflect.deleteProperty(navigator,'storage');
  });
  it('preserves image bytes and earlier conflicting drafts, scoped by revision',async()=>{
    const first=snapshot('doc','one'),next=snapshot('doc','two');
    await writerRecoveryStorage.retain(first);
    await writerRecoveryStorage.retain(next);
    expect(await writerRecoveryStorage.read('doc')).toEqual(next);
    expect(await writerRecoveryStorage.read('foreign')).toBeNull();
    const archived=[...files.entries()].find(([key])=>key.includes('.disputed-'));
    expect(archived&&JSON.parse(archived[1])).toEqual(first);
    await writerRecoveryStorage.clearIfCurrent(first);
    expect(await writerRecoveryStorage.read('doc')).toEqual(next);
    await writerRecoveryStorage.clearIfCurrent(next);
    expect(await writerRecoveryStorage.read('doc')).toBeNull();
    expect(files.has(archived![0])).toBe(true);
  });
  it('keeps previous committed recovery when a write fails',async()=>{
    const first=snapshot('doc','one');
    await writerRecoveryStorage.retain(first);
    failClose=true;
    await expect(writerRecoveryStorage.retain(snapshot('doc','two'))).rejects.toThrow('disk failure');
    expect(await writerRecoveryStorage.read('doc')).toEqual(first);
  });
});
