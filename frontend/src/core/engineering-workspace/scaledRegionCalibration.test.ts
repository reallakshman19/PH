import { describe,expect,it } from 'vitest';
import { fitPlanCalibration,measurePlanSpan } from '@/core/scaled-plan/planCalibration';
import { parseSourceRegion,sameSourceRegionBasis,type SourceRegion,type SourceRegionCalibration } from './sourceRegions';

const region:SourceRegion={id:'region-12345678-1234-1234-1234-123456789abc',pageNumber:2,name:'Pump plan',
  view:'plan',scale:'scaled',lines:'unknown',rect:{x:10,y:20,width:400,height:300}};
const witnesses:SourceRegionCalibration=[
  {span:[{x:30,y:40},{x:230,y:40}],printedMm:1000},
  {span:[{x:40,y:80},{x:40,y:180}],printedMm:500},
];

describe('source-region calibration evidence',()=>{
  it('round-trips printed witnesses, recomputes scale, and keeps a measurement inside the region',()=>{
    const saved=parseSourceRegion({...region,calibration:witnesses});
    expect(saved.calibration).toEqual(witnesses);
    const fit=fitPlanCalibration(saved.rect,...saved.calibration!);
    expect(fit.mmPerPoint).toBe(5);
    expect(measurePlanSpan(saved.rect,fit,[{x:50,y:110},{x:110,y:110}])).toBe(300);
    expect(()=>measurePlanSpan(saved.rect,fit,[{x:50,y:110},{x:411,y:110}])).toThrow(/inside/);
  });
  it('rejects non-plan, NTS, inconsistent, parallel and out-of-region witnesses',()=>{
    expect(()=>parseSourceRegion({...region,view:'isometric',calibration:witnesses})).toThrow(/scaled plan/);
    expect(()=>parseSourceRegion({...region,scale:'nts',calibration:witnesses})).toThrow(/scaled plan/);
    expect(()=>parseSourceRegion({...region,calibration:[witnesses[0],{...witnesses[1],printedMm:650}]})).toThrow(/disagree/);
    expect(()=>parseSourceRegion({...region,calibration:[witnesses[0],witnesses[0]]})).toThrow(/perpendicular/);
    expect(()=>parseSourceRegion({...region,calibration:[witnesses[0],{span:[{x:40,y:19},{x:40,y:119}],printedMm:500}]})).toThrow(/within/);
  });
  it('keeps a rename, but invalidates a moved rectangle, page or changed scale',()=>{
    expect(sameSourceRegionBasis(region,{...region,name:'Renamed'})).toBe(true);
    expect(sameSourceRegionBasis(region,{...region,rect:{...region.rect,x:11}})).toBe(false);
    expect(sameSourceRegionBasis(region,{...region,pageNumber:3})).toBe(false);
    expect(sameSourceRegionBasis(region,{...region,scale:'nts'})).toBe(false);
  });
});
