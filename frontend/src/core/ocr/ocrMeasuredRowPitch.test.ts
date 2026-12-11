import {describe,it,expect} from 'vitest';
import {measuredBorderlessRowPitch} from './ocrMeasuredRowPitch';
const bands=(ys:number[])=>ys.map(y=>[{x:10,y,width:40,height:10},{x:80,y,width:40,height:10}]);
describe('measured physical row pitch',()=>{
 it('CF: preserves nonuniform pitch and last ink height without fabricated rows',()=>{const h=new Float64Array([10,10,10]);measuredBorderlessRowPitch(bands([20,60,105]),h);expect([...h]).toEqual([40,45,10]);});
 it('CF: descending PDF reading order preserves physical pitch',()=>{const h=new Float64Array([10,10,10]);measuredBorderlessRowPitch(bands([105,60,20]),h);expect([...h]).toEqual([45,40,10]);});
 it('GF: overlapping rows or missing measurement retain original heights',()=>{for(const b of [bands([20,25,60]),[...bands([20,60]),[]]]){const h=new Float64Array([10,10,10]);measuredBorderlessRowPitch(b,h);expect([...h]).toEqual([10,10,10]);}});
});
