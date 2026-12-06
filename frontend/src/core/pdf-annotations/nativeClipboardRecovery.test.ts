import {describe,it,expect} from 'vitest';
import {computeFileHash} from '@/core/document/fileHash';
import {nativeResourceIds,exportNativeResources,restoreNativeResources} from './nativeClipboardRecovery';
import type {PdfAnnotation} from '@/core/annotations/types';
describe('native resource recovery',()=>{
  it('exports exact backing and restores only matching referenced identities, retaining partial successes',async()=>{
    const bytes=new Uint8Array([37,80,68,70,1,2,3]);
    const assetId=await computeFileHash(bytes);
    const missing='a'.repeat(64);
    const backup=await exportNativeResources([assetId,missing],async id=>{
      if(id!==assetId)throw new Error('missing');
      return bytes;
    });
    expect(backup.records).toHaveLength(1);
    expect(backup.warnings).toHaveLength(1);
    const received:Uint8Array[]=[];
    const retain=async (value:Uint8Array)=>{
      received.push(value);return {assetId:await computeFileHash(value),persistent:false};
    };
    const result=await restoreNativeResources(backup,new Set([assetId]),retain);
    expect(result).toEqual({restored:1,sessionOnly:1,warnings:[]});
    expect(received[0]).toEqual(bytes);
    expect((await restoreNativeResources(backup,new Set(),retain)).restored).toBe(0);
    const invalid={records:[{...backup.records[0],bytes:btoa('different')}]};
    expect((await restoreNativeResources(invalid,new Set([assetId]),retain)).warnings).toHaveLength(1);
    expect(received).toHaveLength(1);
  });
  it('deduplicates resource identity and ignores invalid claims',()=>{
    const item=(assetId:string)=>({data:{nativeCopySource:{assetId}}} as unknown as PdfAnnotation);
    const id='f'.repeat(64);
    expect([...nativeResourceIds([item(id),item(id),item('not-a-hash')])]).toEqual([id]);
  });
});
