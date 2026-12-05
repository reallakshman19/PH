import {describe,it,expect} from 'vitest';
import {PDFDocument,rgb} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist';
import {acquireRegion} from './acquisition';
import type {CadHarvestedPath,Point2D} from '../cad-geometry/types';
import {profileForRegion,type AcquiredRegion} from './contracts';
import {reconstructRegion} from './reconstruct';
import {buildEngineeringModel} from './engineering';
const p=(x:number,y:number):Point2D=>({x,y});
function line(id:string,a:Point2D,b:Point2D,layerName?:string,dashArray?:number[]):CadHarvestedPath{return {id,layerName,dashArray,strokeWidth:.5,paintingOp:'stroke',subpaths:[{points:[a,b],isClosed:false,operations:[{type:'move',point:a},{type:'line',point:b}]}]};}
function scene(paths:CadHarvestedPath[]):AcquiredRegion{return {input:{documentId:'d',revision:'r',region:{id:'r',name:'P&ID',pageNumber:1,view:'schematic',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths,text:[],ocr:[],raster:[],notes:[]};}
function cubicDot(id:string,x:number,y:number,r=1.4):CadHarvestedPath{
 const k=.5522847498307936*r;
 const a=p(x+r,y),b=p(x,y+r),c=p(x-r,y),d=p(x,y-r);
 return {id,paintingOp:'fill',fillColor:'#000000',strokeWidth:0,
  subpaths:[{points:[a,b,c,d],isClosed:true,operations:[
   {type:'move',point:a},
   {type:'curve',p1:p(x+r,y+k),p2:p(x+k,y+r),p3:b},
   {type:'curve',p1:p(x-k,y+r),p2:p(x-r,y+k),p3:c},
   {type:'curve',p1:p(x-r,y-k),p2:p(x-k,y-r),p3:d},
   {type:'curve',p1:p(x+k,y-r),p2:p(x+r,y-k),p3:a},{type:'close'},
  ]}]};
}
const tPaths=()=>[line('trunk',p(10,40),p(90,40)),line('leg',p(50,40.3),p(50,75))];
function reconstruct(paths:CadHarvestedPath[],connectBranches?:boolean){
 const s=scene(paths);
 const r=reconstructRegion(s,{...profileForRegion(s.input.region),connectBranches});
 return {r,sch:buildEngineeringModel(r).schematic!};
}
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
 it('joins a true filled cubic dot at a solid T while preserving the nearby bare dashed crossing',()=>{
  const marker=cubicDot('joint-dot',50,40);
  const {r,sch}=reconstruct([...tPaths(),marker,line('near-dashed',p(56,28),p(56,55),undefined,[2,2]),
    line('unclassified',p(8,65),p(41,65)),line('separate-signal',p(10,40),p(10,60),'signal')]);
  expect(sch.graph.links.filter(l=>l.kind==='process')).toHaveLength(3);
  expect(sch.graph.links.filter(l=>l.kind==='signal')).toHaveLength(1);
  expect(sch.processGroups).toHaveLength(1);
  const joint=sch.graph.nodes.find(n=>n.point.x===50&&n.point.y===40)!;
  expect(joint).toBeDefined();
  expect(sch.graph.links.filter(l=>l.from===joint.id||l.to===joint.id)).toHaveLength(3);
  expect(sch.unclassified).toHaveLength(2);
  expect(r.remainingPathIds).toContain('joint-dot');
  expect(r.routes.filter(r=>r.schematicKind==='process').flatMap(r=>r.sourceIntervals)
   .map(i=>i&&[i.pathId,i.t0,i.t1])).toEqual([['trunk',0,.5],['trunk',.5,1],['leg',0,1]]);
 });
 it('reads real PDF cubic fill paint to join a T, without joining a separate crossing',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([100,100]),black=rgb(0,0,0);
  page.drawLine({start:p(10,60),end:p(90,60),thickness:.5,color:black});
  page.drawLine({start:p(50,59.7),end:p(50,25),thickness:.5,color:black});
  page.drawCircle({x:50,y:60,size:1.4,color:black});
  page.drawLine({start:p(56,75),end:p(56,50),thickness:.5,color:black,dashArray:[2,2]});
  const original=await pdf.save();
  const doc=await getDocument({data:original.slice(),verbosity:0}).promise;
  try{
   const input=scene([]).input,profile=profileForRegion(input.region);
   const acquired=await acquireRegion(await doc.getPage(1),input,profile);
   expect(acquired.notes).toEqual([]);
   expect(acquired.paths.filter(path=>path.paintingOp==='fill')).toHaveLength(1);
   const {schematic}=buildEngineeringModel(reconstructRegion(acquired,profile));
   expect(schematic?.graph.links).toHaveLength(3);
   expect(schematic?.processGroups).toHaveLength(1);
   expect(schematic?.unclassified).toHaveLength(1);
  }finally{await doc.destroy();}
 });
 it('rejoins three round-off-separated dot terminals without bridging a real gap',()=>{
  const marker={...cubicDot('printed-dot',50,40,2.7),paintingOp:'fill-even-odd' as const};
  const west=line('west',p(10,40),p(47.292,40));
  const east=line('east',p(52.705,40),p(91,40));
  const north=(tip:number)=>line('north',p(50,10),p(50,tip));
  const unrelated=line('dashed-crossing',p(65,20),p(65,55),undefined,[2,2]);
  const {r,sch}=reconstruct([west,east,north(37.297),marker,unrelated]);
  const joint=sch.graph.nodes.find(n=>n.point.x===50&&n.point.y===40)!;
  expect(sch.graph.links.filter(l=>l.kind==='process'&&(l.from===joint.id||l.to===joint.id))).toHaveLength(3);
  expect(sch.unclassified).toHaveLength(1);
  expect(r.routes.find(r=>r.sourceIntervals?.[0]?.pathId==='west')?.curve).toEqual({kind:'line',line:{a:p(10,40),b:p(47.292,40)}});
  expect(reconstruct([west,east,north(37.25),marker,unrelated]).sch.processGroups).toHaveLength(0);
 });
 it('does not infer process from bare, hollow, oversized or clipped junction appearances',()=>{
  const hollow={...cubicDot('hollow',50,40),paintingOp:'stroke' as const};
  const clipped=cubicDot('clipped',50,40);
  clipped.clips=[{rule:'nonzero',subpaths:clipped.subpaths}];
  for(const markers of [[],[hollow],[cubicDot('circle-device',50,40,5)],[clipped]]){
   const {sch}=reconstruct([...tPaths(),...markers]);
   expect(sch.graph.links).toHaveLength(0);
   expect(sch.unclassified).toHaveLength(2);
  }
 });
 it('holds a dot when a dashed, layered signal or conflicting solid style also touches it',()=>{
  const marker=cubicDot('dot',50,40);
  for(const conflict of [
   line('direct-dash',p(50,10),p(50,40),undefined,[1,1]),
   line('direct-signal',p(50,10),p(50,40),'control'),
   {...line('another-solid',p(50,10),p(50,40)),strokeWidth:1.5},
  ]){
   const {sch}=reconstruct([...tPaths(),marker,conflict]);
   expect(sch.processGroups).toHaveLength(0);
   expect(sch.unclassified.length).toBeGreaterThanOrEqual(2);
  }
  expect(reconstruct([...tPaths(),marker],false).sch.processGroups).toHaveLength(0);
 });
 it('joins two dotted sites on one source stroke without merging at bare external endpoints',()=>{
  const {sch}=reconstruct([line('run',p(10,40),p(90,40)),line('leg1',p(30,40),p(50,75)),
   line('leg2',p(70,40),p(50,75)),cubicDot('dot1',30,40),cubicDot('dot2',70,40)]);
  expect(sch.graph.links).toHaveLength(5);
  expect(sch.processGroups).toHaveLength(1);
  const bare=sch.graph.nodes.filter(n=>n.point.x===50&&n.point.y===75);
  expect(bare).toHaveLength(2);
  for(const n of bare)expect(sch.graph.links.filter(l=>l.from===n.id||l.to===n.id)).toHaveLength(1);
 });
 it('does not hold a manually moved leg on a source dot or trust malformed archive witnesses',()=>{
  const {r}=reconstruct([...tPaths(),cubicDot('dot',50,40)]);
  const leg=r.routes.find(route=>route.sourceIntervals?.[0]?.pathId==='leg')!;
  const getMoved=(x:number,malformed=false)=>buildEngineeringModel({...r,routes:r.routes.map(route=>route!==leg?route:{
   ...leg,
   curve:{kind:'line' as const,line:{a:p(x,40.3),b:p(x,75)}},
   schematicJunctions:malformed?[{sourcePathId:'dot',point:p(50,40),radius:Infinity},null]:leg.schematicJunctions,
  })}).schematic!;
  for(const model of [getMoved(57),getMoved(50.8),getMoved(50,true)]){
   const joint=model.graph.nodes.find(n=>n.point.x===50&&n.point.y===40)!;
   expect(model.graph.links.filter(l=>l.from===joint.id||l.to===joint.id)).toHaveLength(2);
   expect(model.processGroups).toHaveLength(2);
  }
  expect(getMoved(50.1).processGroups).toHaveLength(1);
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
