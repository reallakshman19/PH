import {describe,it,expect} from 'vitest';
import {recoverMeasuredRowHeights} from './ocrTableRowHeights';
describe('source rowspan measurements',()=>{
 it('CF: preserves independently measured rows and recovers exactly one unknown',()=>{
  const heights=new Float64Array([20,0,10]);recoverMeasuredRowHeights(heights,[{row:0,span:2,height:52},{row:1,span:2,height:42}]);expect([...heights]).toEqual([20,32,10]);
 });
 it('GF: never guess conflicting or underdetermined span heights',()=>{
  const heights=new Float64Array([20,0,10,0]);recoverMeasuredRowHeights(heights,[{row:0,span:2,height:52},{row:1,span:2,height:45},{row:1,span:3,height:90}]);expect([...heights]).toEqual([20,0,10,0]);
 });
});
