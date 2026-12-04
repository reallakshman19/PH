import { describe,it,expect } from 'vitest';
import { associateTracks, tracksToCurves } from './curveTracking';
import { fuseCandidates, associateLegends } from './curveFusion';
import type { VectorCurve } from './vectorChart';
import type { Pixels } from './rasterChart';

describe('multi-series continuity',()=>{
 it('keeps parallel same-colour traces separate',()=>{
  const columns=Array.from({length:40},(_,i)=>[{x:i/100,y:.2},{x:i/100,y:.7}]);
  const t=associateTracks(columns,100,100);expect(t).toHaveLength(2);expect(t.every(v=>v.segments.length===39)).toBe(true);
 });
 it('preserves direction across merged crossing observation',()=>{
  const columns=Array.from({length:41},(_,i)=>i===20?[{x:i/100,y:.5}]:[{x:i/100,y:.3+i*.01},{x:i/100,y:.7-i*.01}].sort((a,b)=>a.y-b.y));
  const t=associateTracks(columns,100,100);expect(t).toHaveLength(2);expect(t[0].points.at(-1)?.y).toBeCloseTo(.7);expect(t[1].points.at(-1)?.y).toBeCloseTo(.3);
 });
 it('keeps gaps missing unless interpolation explicitly requested',()=>{
  const columns=Array.from({length:20},(_,i)=>i===8||i===9?[]:[{x:i/100,y:.4}]);
  const a=associateTracks(columns,100,100,{maxGap:4}),b=associateTracks(columns,100,100,{maxGap:4,bridgeGaps:true});
  expect(a).toHaveLength(1);expect(a[0].gaps).toBe(1);expect(b[0].segments.length).toBe(a[0].segments.length+1);expect(b[0].segments.some(s=>s.kind==='line'&&s.estimated)).toBe(true);
 });
 it('does not bridge long missing intervals',()=>{
  const cols=Array.from({length:30},(_,i)=>i>5&&i<20?[]:[{x:i/100,y:.4}]);expect(associateTracks(cols,100,100,{bridgeGaps:true,maxGap:3})).toHaveLength(2);
 });
 it('gives different candidate IDs to same colour tracks',()=>{const t=associateTracks(Array.from({length:5},(_,i)=>[{x:i/100,y:.2},{x:i/100,y:.7}]),100,100);expect(new Set(tracksToCurves(t,'#111111').map(c=>c.id)).size).toBe(2);});
});
describe('hybrid candidates',()=>{
 const curve=(id:string,y:number):VectorCurve=>({id,color:'#2266bb',segments:Array.from({length:100},(_,i)=>({kind:'line',a:{x:i/100,y},b:{x:(i+1)/100,y}}))});
 it('retains duplicate sources and leaves different geometry separate',()=>{const result=fuseCandidates([curve('v',.2)],[curve('r',.201),curve('other',.6)]);expect(result).toHaveLength(3);expect(result[1].duplicateOf).toBe('v');expect(result[2].duplicateOf).toBeUndefined();});
 it('does not guess names for same-colour competitors',()=>{const pixels:Pixels={width:100,height:100,data:new Uint8ClampedArray(40000).fill(255)};const result=associateLegends([curve('a',.2),curve('b',.4)],[{text:'Pump A',x:.7,y:.4}],pixels,{left:.1,right:.9,top:.1,bottom:.9});expect(result.every(c=>!c.name)).toBe(true);});
});
