import { describe, expect, it } from 'vitest';
import { formatValue, chartCsv, newChartDraft, recoverPoint, sampleValues, type ChartDraft } from './manualChart';
function fixture(): ChartDraft {
 const d=newChartDraft();
 d.x.anchors=[{point:{x:.1,y:.9},value:'0'},{point:{x:.9,y:.9},value:'300'}];
 d.y.anchors=[{point:{x:.1,y:.9},value:'0'},{point:{x:.1,y:.1},value:'100'}];
 return d;
}
describe('manual chart kernel',()=>{
 it('rejects invalid multipliers consistently in recovered values',()=>{
  const d=fixture();for(const multiplier of [0,-1,Infinity,NaN]){d.x.multiplier=multiplier;expect(recoverPoint(d,{x:.5,y:.5}).x).toBeNull();}
 });
 it('keeps an overflowed stacked contribution blank',()=>{
  const d=fixture();d.y.anchors[0]!.value='0';d.y.anchors[1]!.value='1e308';
  const s={id:1,series:'A',point:{x:.5,y:.1},basePoint:{x:.5,y:1.7}};
  expect(sampleValues(d,s).y).toBeNull();
  expect(formatValue(Infinity)).toBe('');expect(formatValue(NaN)).toBe('');
 });

 it('maps image coordinates to engineering values',()=>{const p=recoverPoint(fixture(),{x:.5,y:.3});expect(p.x).toBeCloseTo(150);expect(p.y).toBeCloseTo(75);});
 it('supports logarithmic and reversed axes',()=>{const d=fixture();d.x.scale='log';d.x.anchors[0]!.value='1000';d.x.anchors[1]!.value='1';expect(recoverPoint(d,{x:.5,y:.5}).x).toBeCloseTo(Math.sqrt(1000));});
 it('supports an affine skewed chart with different anchor origins',()=>{const d=fixture();d.x.anchors=[{point:{x:.2,y:.8},value:'10'},{point:{x:.8,y:.6},value:'40'}];d.y.anchors=[{point:{x:.25,y:.7},value:'20'},{point:{x:.45,y:.3},value:'60'}];const p=recoverPoint(d,{x:.6,y:.5});expect(p.x).toBeCloseTo(25);expect(p.y).toBeCloseTo(30);});
 it('returns blank for missing or parallel calibration',()=>{expect(recoverPoint(newChartDraft(),{x:.5,y:.5})).toEqual({x:null,y:null});const d=fixture();d.y.anchors=d.x.anchors;expect(recoverPoint(d,{x:.5,y:.5})).toEqual({x:null,y:null});});
 it('keeps valid axis values and blanks invalid logarithmic values',()=>{const d=fixture();d.x.scale='log';const p=recoverPoint(d,{x:.5,y:.5});expect(p.x).toBeNull();expect(p.y).toBeCloseTo(50);});
 it('supports manual overrides and partial CSV export',()=>{const d=newChartDraft();d.samples=[{id:1,point:{x:.5,y:.5},series:'A, "test"',overrideX:'15'}];expect(sampleValues(d,d.samples[0])).toEqual({x:15,y:null});expect(chartCsv(d)).toContain('"A, ""test""",15,,"manual"\r\n');});
 it('escapes spreadsheet formulas in labels',()=>{const d=newChartDraft();d.x.label='=1+1';expect(chartCsv(d)).toContain('"\'=1+1"');});
});
