import { describe,it,expect } from 'vitest';
import { leftAxisMargin,unrotateMarginPoint,isScaleWord,marginTextBands } from './rotatedMarginGeometry';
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

describe('rotated axis text bands',()=>{
 it('separates title and scale-word rows from an unrelated tick row',()=>{
  const width=600,height=240,data=new Uint8ClampedArray(width*height*4).fill(255);
  for(const [x0,x1,y0,y1] of [[80,440,80,115],[140,360,130,155],[8,590,210,230]]){
   for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)if(x%13<8)data.fill(0,(y*width+x)*4,(y*width+x)*4+3);
  }
  const rows=marginTextBands({width,height,data});
  expect(rows).toHaveLength(3);expect(rows[1].x).toBeGreaterThan(130);
  expect(rows[1].y).toBeGreaterThan(120);expect(rows[1].y+rows[1].height).toBeLessThan(170);
 });
 it('does not produce word crops from a blank margin',()=>{
  expect(marginTextBands({width:200,height:100,data:new Uint8ClampedArray(80000).fill(255)})).toEqual([]);
 });
});
