import { describe, expect, it } from 'vitest';
import { fitPlanCalibration, measurePlanSpan, parsePrintedMm, planBox, type PlanWitness } from './planCalibration';

const a:PlanWitness={span:[{x:20,y:25},{x:220,y:25}],printedMm:1000};
const b:PlanWitness={span:[{x:30,y:30},{x:30,y:130}],printedMm:500};
const area={x:0,y:0,width:300,height:300};

describe('source plan calibration',()=>{
  it('derives a uniform scale from two independent directions and checks a holdout span',()=>{
    const fit=fitPlanCalibration(area,a,b);
    expect(fit.mmPerPoint).toBe(5);
    expect(fit.scaleDenominator).toBeCloseTo(14.1732,4);
    expect(fit.differencePercent).toBe(0);
    expect(fit.includedAngleDegrees).toBe(90);
    expect(measurePlanSpan(area,fit,[{x:10,y:20},{x:70,y:20}])).toBe(300);
  });
  it('rejects mismatched scale instead of introducing independent axis transforms',()=>{
    expect(()=>fitPlanCalibration(area,a,{...b,printedMm:550})).toThrow('disagree');
  });
  it('rejects duplicate, same direction, short and out-of-area geometry',()=>{
    expect(()=>fitPlanCalibration(area,a,a)).toThrow('perpendicular');
    expect(()=>fitPlanCalibration(area,a,{...b,span:[{x:30,y:27},{x:30,y:29}]})).toThrow('distinct endpoints');
    expect(()=>fitPlanCalibration(area,a,{...b,span:[{x:30,y:50},{x:30,y:305}]})).toThrow('within');
    const fit=fitPlanCalibration(area,a,b);
    expect(()=>measurePlanSpan(area,fit,[{x:10,y:20},{x:310,y:20}])).toThrow('inside');
  });
  it('validates the area, numbers, and explicit unit input',()=>{
    expect(planBox([{x:100,y:150},{x:40,y:45}],area)).toEqual({x:40,y:45,width:60,height:105});
    expect(()=>planBox([{x:20,y:30},{x:20,y:120}],area)).toThrow('opposite');
    for(const v of ['','100m','1e4','.0','1,000','Infinity','0','-50'])expect(()=>parsePrintedMm(v)).toThrow();
    expect(parsePrintedMm('3000.25')).toBe(3000.25);
  });
});
