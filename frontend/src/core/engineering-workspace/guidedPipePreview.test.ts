import { describe, expect, it } from 'vitest';
import type { SourceScene, SourceScenePath } from '@/core/cad-geometry/sourceScene';
import { buildGuidedNtsPreview, guidedNtsIssue } from './guidedPipePreview';
import type { SourceRegion } from './sourceRegions';

const region:SourceRegion={id:'region-12345678-1234-1234-1234-123456789abc',pageNumber:3,name:'Run',
  rect:{x:10,y:10,width:150,height:130},view:'plan',scale:'nts',lines:'centerline'};
const line=(id:string, from:number, to:number, y=50): SourceScenePath => {
  const a={x:from,y}, b={x:to,y};
  return {id,paintingOp:'stroke',strokeWidth:1,bounds:{x:from-2,y:y-2,width:to-from+4,height:4},
    subpaths:[{isClosed:false,points:[a,b],operations:[{type:'move',point:a},{type:'line',point:b}]}]};
};
const scene=(paths: SourceScenePath[]):SourceScene=>({pageNumber:3,width:200,height:200,region:region.rect,paths,outside:0,
  crossing:0,imageOps:0,clipOps:0,layers:[]});

describe('guided NTS pipe preview', ()=>{
  it('uses sheet millimetres and withholds unsupported strokes and unverified joints',()=>{
    const source=scene([line('a',20,50),line('b',60,100),{...line('c',30,120,80),dashArray:[3,3]}]);
    const result=buildGuidedNtsPreview(region,source,6);
    expect(result.scene.paths.map(p=>p.id)).toEqual(['a','b']);
    expect(result.unsupported).toBe(1);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.gapMm).toBeCloseTo(10*25.4/72);
    expect(result.candidates[0]?.reason).toBe('line or bore missing');
    expect(buildGuidedNtsPreview(region,source,3).candidates).toEqual([]);
  });
  it('refuses selection, outline, projection and scale mismatches',()=>{
    expect(guidedNtsIssue({...region,view:'isometric'})).toMatch(/2D plans/);
    expect(guidedNtsIssue({...region,lines:'paired-outlines'})).toMatch(/centerlines/);
    expect(guidedNtsIssue({...region,scale:'scaled'})).toMatch(/calibration/);
    expect(()=>buildGuidedNtsPreview(region,{...scene([]),crossing:undefined},6)).toThrow(/does not match/);
    expect(()=>buildGuidedNtsPreview(region,scene([]),0)).toThrow(/greater than 0/);
    const larger=scene([line('a',20,50),line('b',70,100)]);
    expect(buildGuidedNtsPreview(region,larger,6).candidates).toHaveLength(0);
    expect(buildGuidedNtsPreview(region,larger,7.1).candidates[0]?.gapMm).toBeCloseTo(20*25.4/72);
  });
});
