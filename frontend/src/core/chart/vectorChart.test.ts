import { describe, expect, it } from 'vitest';
import { newChartDraft, recoverPoint } from './manualChart';
import { intersectCurve, intervalValues, unitRoots, type VectorCurve } from './vectorChart';
const draft=()=>{const d=newChartDraft();d.x.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:1,y:1},value:'100'}];d.y.anchors=[{point:{x:0,y:1},value:'0'},{point:{x:0,y:0},value:'100'}];return d;};
const curve:VectorCurve={id:'c',color:'blue',segments:[{kind:'cubic',a:{x:0,y:1},b:{x:1/3,y:1},c:{x:2/3,y:2/3},d:{x:1,y:0}}]};
describe('vector chart calculations',()=>{
 it('samples exact quadratic represented by cubic Bezier',()=>{const d=draft();const h=intersectCurve(curve,d,'x',50);expect(h).toHaveLength(1);expect(recoverPoint(d,h[0].point).y).toBeCloseTo(25,8);});
 it('inverse lookup',()=>{const d=draft();expect(recoverPoint(d,intersectCurve(curve,d,'y',25)[0].point).x).toBeCloseTo(50,8);});
 it('retains three distinct roots',()=>{expect(unitRoots([-.08,.66,-1.5,1])).toEqual([expect.closeTo(.2,8),expect.closeTo(.5,8),expect.closeTo(.8,8)]);});
 it('detects tangent roots',()=>{expect(unitRoots([.25,-1,1])).toEqual([expect.closeTo(.5,9)]);});
 it('handles reversed log axis',()=>{const d=draft();d.x.scale='log';d.x.anchors[0]!.value='100';d.x.anchors[1]!.value='1';expect(recoverPoint(d,intersectCurve(curve,d,'x',10)[0].point).y).toBeCloseTo(25,8);});
 it('does not extrapolate',()=>{expect(intersectCurve(curve,draft(),'x',110)).toEqual([]);});
 it('deduplicates shared vertices',()=>{const c:VectorCurve={id:'l',color:'black',segments:[{kind:'line',a:{x:0,y:1},b:{x:.5,y:.5}},{kind:'line',a:{x:.5,y:.5},b:{x:1,y:0}}]};expect(intersectCurve(c,draft(),'x',50)).toHaveLength(1);});
 it('marks vertical coincident segment endpoints',()=>{const c:VectorCurve={id:'l',color:'black',segments:[{kind:'line',a:{x:.5,y:.1},b:{x:.5,y:.9}}]};expect(intersectCurve(c,draft(),'x',50)).toHaveLength(2);expect(intersectCurve(c,draft(),'x',50).every(h=>h.coincident)).toBe(true);});
 it('generates intervals without unbounded allocation',()=>{expect(intervalValues(0,1,.25)).toEqual([0,.25,.5,.75,1]);expect(intervalValues(0,1,0)).toBeNull();expect(intervalValues(0,100000,1)).toBeNull();});
});
