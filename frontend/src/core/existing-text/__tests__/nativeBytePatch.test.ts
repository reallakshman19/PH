import {describe,it,expect} from 'vitest';
import {planNativeBytePatches} from '../nativeBytePatch';
const enc=(v:string)=>new TextEncoder().encode(v), dec=(v:Uint8Array)=>new TextDecoder().decode(v);
describe('physical stream patch planning',()=>{
  it('preserves untouched bytes and maps output intervals for unordered mutations',()=>{
    const live=enc('abCDxyzEFgh');
    const result=planNativeBytePatches(live,live,[{start:7,end:9,bytes:enc('W')},{start:2,end:4,bytes:enc('123')}]);
    expect(dec(result.bytes)).toBe('ab123xyzWgh');
    expect(result.ranges).toEqual([{sourceStart:2,sourceEnd:4,outputStart:2,outputEnd:5},{sourceStart:7,sourceEnd:9,outputStart:8,outputEnd:9}]);
    expect(dec(live)).toBe('abCDxyzEFgh');
  });
  it.each([{start:0,end:7},{start:-1,end:1},{start:1,end:0},{start:0.5,end:1}])('rejects invalid range %o',range=>{
    const live=enc('abcdef');expect(()=>planNativeBytePatches(live,live,[{...range,bytes:enc('X')}])).toThrow();
  });
  it('rejects equal-length stale decoded stream',()=>expect(()=>planNativeBytePatches(enc('abc'),enc('abd'),[])).toThrow());
  it('rejects overlap and ambiguous same-anchor insertions',()=>{
    const live=enc('abcdef');
    for(const start of [1,2])expect(()=>planNativeBytePatches(live,live,[{start:1,end:4,bytes:enc('X')},{start,end:start,bytes:enc('Y')}])).toThrow();
  });
});
