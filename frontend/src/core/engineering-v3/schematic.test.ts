import {describe,it,expect} from 'vitest';
import type {CadHarvestedPath,Point2D} from '../cad-geometry/types';
import {profileForRegion,type AcquiredRegion} from './contracts';
import {reconstructRegion} from './reconstruct';
import {buildEngineeringModel} from './engineering';
const p=(x:number,y:number):Point2D=>({x,y});
function line(id:string,a:Point2D,b:Point2D,layerName?:string,dashArray?:number[]):CadHarvestedPath{return {id,layerName,dashArray,strokeWidth:.5,paintingOp:'stroke',subpaths:[{points:[a,b],isClosed:false,operations:[{type:'move',point:a},{type:'line',point:b}]}]};}
function scene(paths:CadHarvestedPath[]):AcquiredRegion{return {input:{documentId:'d',revision:'r',region:{id:'r',name:'P&ID',pageNumber:1,view:'schematic',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths,text:[],ocr:[],raster:[],notes:[]};}
describe('logical P&ID interpretation',()=>{
 it('does not connect coincident signal and process endpoints or infer physical quantities',()=>{
  const s=scene([line('p',p(10,10),p(50,10),'P-PIPE'),line('s',p(50,10),p(50,50),'P-SIGNAL')]);
  const model=buildEngineeringModel(reconstructRegion(s,profileForRegion(s.input.region)),{spatial:{mmPerPt:10}});
  expect(model.schematic?.graph.nodes).toHaveLength(4);expect(model.schematic?.processGroups).toHaveLength(1);expect(model.schematic?.signalGroups).toHaveLength(1);expect(model.components).toEqual([]);expect(model.spatial.routes.every(r=>!Object.keys(r.start).length)).toBe(true);
 });
 it('retains dashed unclassified lines and permits logical reclassification',()=>{
  const s=scene([line('d',p(10,10),p(90,10),undefined,[2,2])]),r=reconstructRegion(s,profileForRegion(s.input.region));
  expect(buildEngineeringModel(r).schematic?.unclassified).toHaveLength(1);
  expect(buildEngineeringModel(r,{schematicKinds:{[r.routes[0].id]:'signal'}}).schematic?.signalGroups).toHaveLength(1);
 });
});
