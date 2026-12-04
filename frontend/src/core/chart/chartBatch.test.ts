import { describe,it,expect } from 'vitest';
import { axisMultiplier,calibrateLabels } from './autoCalibration';
import { newChartDraft,recoverPoint } from './manualChart';
import { batchSamples,wideBatch } from './chartBatch';
import { intersectCurve,type VectorCurve } from './vectorChart';
import { decodeChartDraft,detachChartLocations } from './chartCodec';
const plot={left:.15,right:.92,top:.23,bottom:.82};
const d=()=>{const q=newChartDraft();q.x.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:1,y:1},value:'100'}];q.y.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:0,y:0},value:'10'}];q.x.multiplier=q.y.multiplier=1000;return q;};
const curve=(id:string,a:number,b:number):VectorCurve=>({id,color:'#000000',name:id,segments:[{kind:'line',a:{x:a,y:.2},b:{x:b,y:.8}}]});
describe('axis multipliers and multi-series batches',()=>{
 it('preserves a detached batch including blank intersections',()=>{
  const q=d();q.samples=batchSamples(q,[curve('A',0,1),curve('B',.4,.6)],'x',[12345.6789012345,50000],'left','batch');
  expect(wideBatch(detachChartLocations(q))).toEqual(wideBatch(q));
 });

 it('scopes Thousands to each axis and ignores title words',()=>{const labels=[{text:'Thousands',x:.5,y:.9},{text:'Thousands',x:.08,y:.5},{text:'Millions',x:.5,y:.1}];expect(axisMultiplier(labels,plot,'x')).toBe(1000);expect(axisMultiplier(labels,plot,'y')).toBe(1000);});
 it('retains ambiguity rather than guessing conflicting multipliers',()=>expect(axisMultiplier([{text:'Thousands',x:.5,y:.9},{text:'Millions',x:.6,y:.9}],plot,'x')).toBeUndefined());
 it('auto fits printed ticks and stores multiplier separately',()=>{const fit=calibrateLabels([{text:'0',x:.15,y:.85},{text:'100',x:.92,y:.85},{text:'Thousands',x:.5,y:.9}],plot);expect(fit.x?.axis.multiplier).toBe(1000);});
 it('applies physical units to forward and inverse calculation exactly once',()=>{const q=d(),c=curve('A',0,1);expect(recoverPoint(q,{x:.5,y:.5})).toEqual({x:50000,y:5000});expect(recoverPoint(q,intersectCurve(c,q,'x',50000)[0].point).y).toBeCloseTo(5000);expect(recoverPoint(q,intersectCurve(c,q,'y',5000)[0].point).x).toBeCloseTo(50000);expect(decodeChartDraft(q)).toEqual(q);});
 it('does not relabel old samples after recalibration',()=>{const q=d();q.samples=batchSamples(q,[curve('A',0,1)],'x',[50000],'left','batch');q.x.multiplier=2000;expect(wideBatch(q)?.rows[0]).toEqual([50000,null]);});
 it('preserves missing positions in a wide batch and maintains distinct identities',()=>{const q=d();q.samples=batchSamples(q,[curve('A',0,1),curve('B',.4,.6)],'x',[0,50000,100000],'left','batch');const matrix=wideBatch(q)!;expect(matrix.headers).toEqual(['X','A','B']);expect(matrix.rows[0][2]).toBeNull();expect(matrix.rows[1][2]).toBeCloseTo(5000);expect(matrix.rows[2][2]).toBeNull();expect(decodeChartDraft(q)).toEqual(q);});
});
