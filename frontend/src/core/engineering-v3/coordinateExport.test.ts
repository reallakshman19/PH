import {describe,it,expect} from 'vitest';
import {buildEngineeringModel} from './engineering';
import {profileForRegion,type AcquiredRegion,type RegionResult} from './contracts';
import {exportV3Coordinates} from './coordinateExport';
function model(scaled:boolean){
 const acquired:AcquiredRegion={input:{documentId:'a',revision:'a',region:{id:'r',name:'R',pageNumber:2,view:'plan',scale:scaled?'scaled':'nts',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
 const result:RegionResult={acquired,profile:profileForRegion(acquired.input.region),routes:[{id:'a',kind:'centerline',sourceIds:[],curve:{kind:'line',line:{a:{x:0,y:0},b:{x:10,y:0}}}}],remainingPathIds:[],notes:[]};
 return buildEngineeringModel(result,{spatial:{mmPerPt:10,modelOrigin:{x:100,y:200,z:300}}});
}
describe('existing coordinate export bridge',()=>{
 it('exports real solved XYZ in existing TSV format',()=>{
  const r=exportV3Coordinates(model(true));
  expect(r.rows).toHaveLength(2);expect(r.rows[1].x).toBeCloseTo(200);expect(r.rows[1].z).toBeCloseTo(300);expect(r.tsv).toContain('BranchName\tNodeNumber\tX\tY\tZ');
 });
 it('retains unsolved drawing nodes without inventing physical coordinates',()=>{
  const r=exportV3Coordinates(model(false));
  expect(r.rows).toEqual([]);expect(r.missing).toEqual(['a']);expect(r.partial).toHaveLength(2);
 });
 it('IR-205: shares junction nodeNumbers across connected edges and exports circular arc length instead of chord',()=>{
  const acquired:AcquiredRegion={input:{documentId:'a',revision:'a',region:{id:'r',name:'R',pageNumber:1,view:'plan',scale:'scaled',lines:'centerline',rect:{x:0,y:0,width:200,height:200}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
  const result:RegionResult={
   acquired,profile:profileForRegion(acquired.input.region),remainingPathIds:[],notes:[],
   routes:[
    {id:'r1',kind:'centerline',sourceIds:[],curve:{kind:'line',line:{a:{x:0,y:0},b:{x:50,y:0}}}},
    {id:'arc',kind:'centerline',sourceIds:[],curve:{kind:'ellipse',ellipse:{center:{x:50,y:50},rx:50,ry:50,rotation:0,start:-Math.PI/2,sweep:Math.PI/2}}},
   ],
  };
  const m=buildEngineeringModel(result,{spatial:{mmPerPt:1,modelOrigin:{x:0,y:0,z:0}}});
  const exported=exportV3Coordinates(m);
  expect(exported.rows).toHaveLength(4);
  const r1End=exported.rows.find(r=>r.annotationId==='r1'&&r.segmentIndex===1)!;
  const arcStart=exported.rows.find(r=>r.annotationId==='arc'&&r.segmentIndex===0)!;
  expect(r1End.nodeNumber).toBe(arcStart.nodeNumber);
  expect(arcStart.lengthToNextMm).toBeCloseTo(Math.PI*50/2,5);
 });
});
