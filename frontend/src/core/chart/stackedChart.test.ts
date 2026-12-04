import { describe,it,expect } from 'vitest';
import { detectDiscrete } from './discreteChart';
import { newChartDraft,sampleValues } from './manualChart';
import { categoryForMark } from './chartCategories';
describe('stacked chart segments',()=>{
 it('recovers non-baseline stack segments with explicit base coordinates',()=>{
  const p={width:100,height:100,data:new Uint8ClampedArray(40000).fill(255)};
  for(let y=20;y<40;y++)for(let x=30;x<45;x++)p.data.set([10,100,210,255],(y*100+x)*4);
  const marks=detectDiscrete(p,{left:.1,right:.9,top:.1,bottom:.9},[10,100,210],'stacked',.9);
  expect(marks).toHaveLength(1);expect(marks[0].point.y).toBeCloseTo(.2);expect(marks[0].basePoint?.y).toBeCloseTo(.4);
 });
 it('reports individual stack contribution, not cumulative height',()=>{
  const d=newChartDraft();d.x.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:1,y:1},value:'100'}];d.y.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:0,y:0},value:'100'}];
  expect(sampleValues(d,{id:1,point:{x:.5,y:.2},basePoint:{x:.5,y:.4},series:'A'}).y).toBeCloseTo(20);
 });
 it('suggests nearest nonnumeric category',()=>expect(categoryForMark({x:.3,y:.4},{left:.1,right:.9,top:.1,bottom:.9},[{text:'Pump A',x:.3,y:.95},{text:'Pump B',x:.7,y:.95}])).toBe('Pump A'));
});
