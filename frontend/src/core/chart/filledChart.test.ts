import { describe,it,expect } from 'vitest';
import { areaBoundary,pieShares } from './filledChart';
import { newChartDraft,sampleValues } from './manualChart';
import { decodeChartDraft,detachChartLocations } from './chartCodec';
import { intersectCurve } from './vectorChart';
import type { Pixels,RGB } from './rasterChart';
const image=():Pixels=>({width:200,height:200,data:new Uint8ClampedArray(160000).fill(255)});
const paint=(p:Pixels,x:number,y:number,c:RGB)=>p.data.set([...c,255],(y*p.width+x)*4);
describe('filled chart handlers',()=>{
 it('recovers a filled area boundary against its baseline',()=>{const p=image();for(let x=20;x<180;x++)for(let y=60;y<180;y++)paint(p,x,y,[20,90,210]);const c=areaBoundary(p,{left:.1,right:.9,top:.1,bottom:.9},[20,90,210]);expect(c?.segments.length).toBeGreaterThan(100);expect(c?.segments[0].a.y).toBeCloseTo(.3);});
 it('recovers half-circle sector shares without assigning background',()=>{const p=image(),colors:RGB[]=[[20,90,210],[210,50,20]];for(let y=0;y<200;y++)for(let x=0;x<200;x++)if(Math.hypot(x-100,y-100)<80)paint(p,x,y,colors[y<100?0:1]);const r=pieShares(p,{x:.5,y:.5},{x:.9,y:.5},colors);expect(r.slices).toHaveLength(2);expect(r.slices[0].percentage).toBeCloseTo(50,0);expect(r.unassigned).toBeLessThan(1);});
 it('reports unknown angular coverage instead of renormalizing',()=>{const p=image();for(let y=0;y<100;y++)for(let x=0;x<200;x++)if(Math.hypot(x-100,y-100)<80)paint(p,x,y,[20,90,210]);const r=pieShares(p,{x:.5,y:.5},{x:.9,y:.5},[[20,90,210]]);expect(r.unassigned).toBeCloseTo(50,0);});
});
describe('chart geometry persistence',()=>{
 it('retains full stored numerical precision when detaching coordinates',()=>{
  const d=newChartDraft();d.x.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:1,y:1},value:'100'}];d.y.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:0,y:0},value:'100'}];
  d.samples=[{id:1,series:'A',point:{x:.123456789012345,y:.987654321098765}},{id:2,series:'B',point:{x:0,y:0},located:false,overrideX:'1.2345678901234567',overrideY:''}];
  const values=d.samples.map(s=>sampleValues(d,s));
  const restored=decodeChartDraft(JSON.parse(JSON.stringify(detachChartLocations(d))))!;
  expect(restored.samples.map(s=>sampleValues(restored,s))).toEqual(values);
 });

 it('preserves exact cubic geometry through JSON and supports querying after reload',()=>{const d=newChartDraft();d.x.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:1,y:1},value:'100'}];d.y.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:0,y:0},value:'100'}];d.extraction={vectors:[{id:'c',color:'#000000',segments:[{kind:'cubic',a:{x:0,y:1},b:{x:1/3,y:1},c:{x:2/3,y:2/3},d:{x:1,y:0}}]}],bridgeGaps:true};const copy=decodeChartDraft(JSON.parse(JSON.stringify(d)))!;expect(copy).toEqual(d);expect(intersectCurve(copy.extraction!.vectors![0],copy,'x',50)[0].point.y).toBeCloseTo(.75);});
 it('keeps numeric values when detaching old rotated-crop geometry',()=>{const d=newChartDraft();d.x.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:1,y:1},value:'100'}];d.y.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:0,y:0},value:'100'}];d.samples=[{id:1,series:'A',point:{x:.5,y:.25}}];const next=detachChartLocations(d);expect(sampleValues(next,next.samples[0])).toEqual({x:50,y:75});expect(next.samples[0].located).toBe(false);expect(next.x.anchors).toEqual([null,null]);});
});
