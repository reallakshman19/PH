import {describe,it,expect} from 'vitest';
import {buildReducerMesh} from './reducerMesh';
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
 it('projects a calibrated circular elbow with the existing toroid builder',()=>{
  const r=result();r.profile={...r.profile,scale:'scaled'};
  r.routes=[{id:'a',kind:'paired-boundary',sourceIds:['a'],curve:{kind:'ellipse',ellipse:{center:{x:50,y:50},rx:20,ry:20,rotation:0,start:0,sweep:Math.PI/2}}}];
  const m=buildEngineeringModel(r,{spatial:{mmPerPt:10,modelOrigin:{z:0}},topology:{attributes:{a:{outsideDiameterMm:100,wallThicknessMm:5}}}});
  const p=physicalMeshProjection(m);expect(p.items).toHaveLength(1);expect(p.items[0].mesh.triangleCount).toBeGreaterThan(0);
  expect(p.solidPreviewCount).toBe(0);
 });
 it('creates a closed hollow tapered reducer with the specified end radii',()=>{
  const mesh=buildReducerMesh('r',{x:0,y:0,z:0},{x:0,y:0,z:100},50,25,45,20,128);
  const exact=Math.PI*100/3*(50*50+50*25+25*25-45*45-45*20-20*20);
  expect(mesh.volume/exact).toBeCloseTo(1,2);
  expect(mesh.bounds.minZ).toBe(0);expect(mesh.bounds.maxZ).toBe(100);
 });
 it('uses only explicit physical end diameters for reducers',()=>{
  const r=result();r.profile={...r.profile,scale:'scaled'};
  r.routes=r.routes.map(x=>({...x,componentHint:'reducer',graphicalEndWidthsPt:[20,10]}));
  const opts={spatial:{mmPerPt:10,modelOrigin:{z:0}},topology:{attributes:{a:{outsideDiameterMm:100,wallThicknessMm:5}}}};
  expect(physicalMeshProjection(buildEngineeringModel(r,opts)).items).toHaveLength(0);
  const model=buildEngineeringModel(r,{...opts,topology:{attributes:{a:{...opts.topology.attributes.a,endOutsideDiameterMm:50,endWallThicknessMm:3}}}});
  const projection=physicalMeshProjection(model);expect(projection.items).toHaveLength(1);expect(projection.solidPreviewCount).toBe(0);
 });
 it('uses existing pipe mesh geometry for complete physical routes',()=>{
  const r=result();r.profile={...r.profile,scale:'scaled'};
  const m=buildEngineeringModel(r,{spatial:{mmPerPt:10,modelOrigin:{z:0}},topology:{attributes:{a:{outsideDiameterMm:100,wallThicknessMm:5}}}});
  const p=physicalMeshProjection(m);expect(p.items).toHaveLength(1);expect(p.solidPreviewCount).toBe(0);
 });
});
