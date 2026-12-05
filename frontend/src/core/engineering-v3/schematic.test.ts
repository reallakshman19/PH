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
 it('IR-202: keeps unlayered solid strokes unclassified as unknown',()=>{
  const s=scene([line('u',p(10,20),p(80,20))]);
  const r=reconstructRegion(s,profileForRegion(s.input.region));
  expect(r.routes[0].schematicKind).toBe('unknown');
  expect(buildEngineeringModel(r).schematic?.unclassified).toHaveLength(1);
  expect(buildEngineeringModel(r).schematic?.processGroups).toHaveLength(0);
 });
 it('IR-203: recognizes area-prefixed ISA tags, stacked PEFS bubbles, symbol templates, and ignores period notes',()=>{
  const box=(id:string,x:number,y:number,w:number,h:number):CadHarvestedPath=>({
   id,strokeWidth:.5,paintingOp:'stroke',subpaths:[{points:[p(x,y),p(x+w,y),p(x+w,y+h),p(x,y+h)],isClosed:true,operations:[{type:'move',point:p(x,y)},{type:'line',point:p(x+w,y)},{type:'line',point:p(x+w,y+h)},{type:'line',point:p(x,y+h)},{type:'close'}]}],
  });
  const s:AcquiredRegion={
   ...scene([line('l1',p(0,15),p(10,15),'P-PIPE'),line('l2',p(30,15),p(40,15),'P-PIPE'),box('b1',10,10,20,10),box('b2',50,10,20,10),box('b3',10,40,20,20),box('b4',50,40,20,20)]),
   text:[
    {id:'t1',text:'10-XV-101',x:12,y:12,width:16,height:6,fontSize:6,angleRad:0},
    {id:'t2',text:'01-PT-204',x:52,y:12,width:16,height:6,fontSize:6,angleRad:0},
    {id:'t3',text:'11',x:18,y:42,width:4,height:4,fontSize:4,angleRad:0},
    {id:'t4',text:'YI',x:18,y:48,width:4,height:4,fontSize:4,angleRad:0},
    {id:'t5',text:'10132',x:16,y:54,width:8,height:4,fontSize:4,angleRad:0},
    {id:'t6',text:'TO DEVELOP PRESSURE.',x:52,y:45,width:16,height:5,fontSize:5,angleRad:0},
   ],
  };
  const tpl={id:'tpl-box',name:'Box Equip',componentType:'equipment',portCount:0,segments:[{a:p(0,0),b:p(1,0)},{a:p(1,0),b:p(1,1)},{a:p(1,1),b:p(0,1)},{a:p(0,1),b:p(0,0)}]};
  const r=reconstructRegion(s,{...profileForRegion(s.input.region),symbolTemplates:[tpl]});
  const sch=buildEngineeringModel(r).schematic!;
  expect(sch.devices.some(d=>d.kind==='valve'&&d.label==='10-XV-101'&&d.portNodeIds.length===2)).toBe(true);
  expect(sch.devices.some(d=>d.kind==='instrument'&&d.label==='01-PT-204')).toBe(true);
  expect(sch.devices.some(d=>d.kind==='instrument'&&d.label==='11-YI-10132')).toBe(true);
  expect(sch.devices.some(d=>d.matchedTemplateId==='tpl-box')).toBe(true);
  expect(sch.devices.some(d=>d.kind==='off-page')).toBe(false);
 });
});
