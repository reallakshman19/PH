import {describe,it,expect} from 'vitest';
import {buildEngineeringModel,type EngineeringOptions} from './engineering';
import {profileForRegion,type AcquiredRegion,type RegionResult,type Route} from './contracts';
import {exportV3Coordinates} from './coordinateExport';
import {buildRouteGraph} from './routeGraph';
import type {PartialPoint3} from './spatial';

const pt=(x:number,y:number)=>({x,y});
const line=(id:string,a:ReturnType<typeof pt>,b:ReturnType<typeof pt>):Route=>({
 id,kind:'centerline',sourceIds:[],curve:{kind:'line',line:{a,b}},
});
const arc=(sweep=Math.PI/2,rx=10,ry=10):Route=>({
 id:'bend',kind:'centerline',sourceIds:[],
 curve:{kind:'ellipse',ellipse:{center:pt(0,ry),rx,ry,rotation:0,start:-Math.PI/2,sweep}},
});
function withRoutes(view:RegionResult['profile']['view'],scale:RegionResult['profile']['scale'],routes:Route[],
  coords?:(p:ReturnType<typeof pt>)=>PartialPoint3,extra:EngineeringOptions={}){
 const original=model(true).result;
 const result={...original,routes,profile:{...original.profile,view,scale}};
 const graph=buildRouteGraph(routes,result.profile.tolerancePt);
 const anchors=coords?Object.fromEntries(graph.nodes.map(n=>[n.id,coords(n.point)])):undefined;
 return buildEngineeringModel(result,{...extra,anchors});
}
const startRow=(output:ReturnType<typeof exportV3Coordinates>,id='bend')=>
 output.rows.find(r=>r.annotationId===id&&r.segmentIndex===0)!;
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
 it.each(['plan','isometric'] as const)('does not estimate physical NTS arc length from a %s chord',view=>{
  const m=withRoutes(view,'nts',[arc()],p=>({x:100+p.x*7,y:300+p.y*3,z:18}));
  const out=exportV3Coordinates(m),start=startRow(out);
  expect(out.rows).toHaveLength(2);
  expect(out.missing).toEqual([]);
  expect(start).toMatchObject({x:100,y:300,z:18});
  expect(out.rows[1]).toMatchObject({x:170,y:330,z:18});
  expect(start).not.toHaveProperty('lengthToNextMm');
  expect(out.csv.split('\r\n')[1].split(',')[5]).toBe('-');
  expect(out.tsv.split('\n')[1].split('\t').slice(2)).toEqual(['100','300','18']);
 });
 it('keeps XYZ but never writes sheet arc points as millimetres for a closed NTS curve',()=>{
  const m=withRoutes('isometric','nts',[arc(2*Math.PI)],()=>({x:400,y:300,z:200}));
  expect(m.topology.graph.edges[0].start).toBe(m.topology.graph.edges[0].end);
  const out=exportV3Coordinates(m);
  expect(out.rows).toHaveLength(2);
  expect(out.rows[0].nodeNumber).toBe(out.rows[1].nodeNumber);
  expect(out.rows[0]).not.toHaveProperty('lengthToNextMm');
  expect(JSON.stringify(out.rows)).not.toContain('lengthToNextMm');
 });
 it('exports full circular length for a closed curve in a calibrated plane',()=>{
  const m=withRoutes('plan','scaled',[arc(2*Math.PI)],undefined,{spatial:{mmPerPt:2,modelOrigin:{z:300}}});
  const out=exportV3Coordinates(m);
  expect(out.rows).toHaveLength(2);
  expect(out.rows[0].nodeNumber).toBe(out.rows[1].nodeNumber);
  expect(out.rows[0].lengthToNextMm).toBeCloseTo(40*Math.PI,8);
 });
 it('does not infer a planar arc length when the solved chord has an out-of-plane component',()=>{
  const m=withRoutes('plan','scaled',[arc()],p=>({x:p.x*2,y:-p.y*2,z:300+p.y}),
    {spatial:{mmPerPt:2}});
  const out=exportV3Coordinates(m);
  expect(out.rows.map(r=>r.z)).toEqual([300,310]);
  expect(startRow(out)).not.toHaveProperty('lengthToNextMm');
 });
 it('uses explicit written arc length and keeps the true XYZ straight distance',()=>{
  const m=withRoutes('isometric','nts',[arc(),line('free',pt(20,0),pt(30,5))],
    p=>({x:p.x*3,y:p.y*8,z:p.x*4}),{spatial:{routeLengthsMm:{bend:123.45}}});
  const out=exportV3Coordinates(m);
  expect(startRow(out).lengthToNextMm).toBe(123.45);
  expect(startRow(out,'free').lengthToNextMm).toBeCloseTo(Math.hypot(30,40,40));
  expect(out.csv).toContain(',123.45,');
 });
 it('preserves independently witnessed straight length from related dimensions',()=>{
  const m=withRoutes('isometric','nts',[line('written',pt(0,0),pt(10,0))],
    p=>({x:p.x*3,y:10,z:5}),{contextDimensions:[{
      id:'witness',routeId:'written',labelId:'text',dimensionPathId:'witness-line',
      valueMm:185,endpointErrorPt:0,offsetPt:15,score:1,
    }]});
  expect(startRow(exportV3Coordinates(m),'written').lengthToNextMm).toBe(185);
 });
 it('exports the actual solved 3D bend instead of the different projected ellipse',()=>{
  const m=withRoutes('isometric','nts',[
    line('inlet',pt(-10,0),pt(0,0)),arc(Math.PI/2,20,10),line('outlet',pt(20,10),pt(20,20)),
  ],p=>({x:p.x*(150/20),y:0,z:p.y*(150/10)}));
  // Physical bend is in X/Z, even though sheet radius is non-circular.
  const bendComponent=m.components.find(c=>c.routeIds.length===1&&c.routeIds[0]==='bend')!;
  expect(m.physicalElbows[bendComponent.id]?.radiusMm).toBeCloseTo(150);
  expect(startRow(exportV3Coordinates(m)).lengthToNextMm).toBeCloseTo(150*Math.PI/2,8);
 });

});
