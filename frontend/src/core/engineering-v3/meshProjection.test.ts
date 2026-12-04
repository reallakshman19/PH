import {describe,it,expect} from 'vitest';
import {drawingMeshProjection,physicalMeshProjection} from './meshProjection';
import {buildEngineeringModel} from './engineering';
import {profileForRegion,type AcquiredRegion,type RegionResult} from './contracts';
function result():RegionResult{
 const acquired:AcquiredRegion={input:{documentId:'d',revision:'1',region:{id:'r',name:'r',pageNumber:1,view:'plan',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
 return {acquired,profile:profileForRegion(acquired.input.region),routes:[{id:'a',kind:'centerline',sourceIds:['a'],curve:{kind:'line',line:{a:{x:0,y:0},b:{x:60,y:0}}}}],remainingPathIds:[],notes:[]};
}
describe('V3 mesh projection',()=>{
 it('shows drawing-only geometry without fabricating physical geometry',()=>{
  const m=buildEngineeringModel(result());
  expect(physicalMeshProjection(m).items).toHaveLength(0);
  expect(drawingMeshProjection(m).items).toHaveLength(1);
  expect(m.associated.lengths.a).toBeUndefined();
 });
 it('uses existing pipe mesh geometry for complete physical routes',()=>{
  const r=result();r.profile={...r.profile,scale:'scaled'};
  const m=buildEngineeringModel(r,{spatial:{mmPerPt:10,modelOrigin:{z:0}},topology:{attributes:{a:{outsideDiameterMm:100,wallThicknessMm:5}}}});
  const p=physicalMeshProjection(m);expect(p.items).toHaveLength(1);expect(p.solidPreviewCount).toBe(0);
 });
});
