import {describe,it,expect} from 'vitest';
import {reviewLineCrop} from './reviewLineCrop';
import type {OcrLineReadingPair} from './compareOcrLineReadings';
const pair:OcrLineReadingPair={primary:{id:'a',text:'+12.50',bbox:{x:40,y:50,width:60,height:12}},alternate:{id:'b',text:'−12.50',bbox:{x:38,y:48,width:64,height:16}},agrees:false};
describe('physical retry crops',()=>{
 it('CF: includes both measured readings without changing either',()=>{
  const before=JSON.stringify(pair);
  expect(reviewLineCrop(pair)).toEqual({x:38,y:48,width:64,height:16});
  expect(JSON.stringify(pair)).toBe(before);
 });
 it('GF: respects owner-selected region and rejects disjoint readings',()=>{
  expect(reviewLineCrop(pair,{x:40,y:50,width:60,height:12})).toEqual(pair.primary.bbox);
  expect(reviewLineCrop({...pair,alternate:{...pair.alternate,bbox:{x:200,y:50,width:60,height:12}}})).toBeUndefined();
 });
});
