import { describe,it,expect } from 'vitest';
import { leftAxisMargin,unrotateMarginPoint,isScaleWord } from './rotatedMarginGeometry';
import { axisMultiplier } from './autoCalibration';
describe('rotated chart margin coordinates',()=>{
 const rect={x:10,y:30,width:40,height:160};
 it('maps both quarter-turn OCR word centers to the same source point',()=>{
  const cw=unrotateMarginPoint(rect,'cw',260,30,2,438,272);
  const ccw=unrotateMarginPoint(rect,'ccw',60,50,2,438,272);
  expect(cw).toEqual(ccw);expect(cw.x).toBeCloseTo(25/438);expect(cw.y).toBeCloseTo(60/272);
 });
 it('bounds the left margin without entering the chart plot',()=>{
  const plot={left:.15,right:.93,top:.23,bottom:.82};
  const margin=leftAxisMargin(plot,438,272)!;
  expect(margin.x).toBe(0);expect(margin.x+margin.width).toBeLessThan(plot.left*438);
 });
 it('uses a complete rotated scale word without applying it to X',()=>{
  const plot={left:.15,right:.93,top:.23,bottom:.82};
  const label={text:'Thousands',x:.08,y:.5};
  expect(isScaleWord(label)).toBe(true);expect(axisMultiplier([label],plot,'y')).toBe(1000);expect(axisMultiplier([label],plot,'x')).toBeUndefined();
  expect(isScaleWord({...label,text:'Thous'})).toBe(false);
 });
});
