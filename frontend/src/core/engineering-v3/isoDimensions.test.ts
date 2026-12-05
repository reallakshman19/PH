import {describe,expect,it} from 'vitest';
import {PDFDocument,StandardFonts,clip,endPath,lineTo,moveTo,rectangle,setLineWidth,stroke} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist';
import type {CadHarvestedPath,CadTextAnchor,Point2D} from '../cad-geometry/types';
import {acquireRegion} from './acquisition';
import {profileForRegion,type RegionResult,type Route} from './contracts';
import {associateLengths,findDimensionCandidates} from './dimensions';

const p=(x:number,y:number)=>({x,y});
const origin=p(25,25),tip=p(125,25),frame=[p(0,0),p(225,0),p(225,180),p(0,180)];
const ops=(points:Point2D[])=>[{type:'move' as const,point:points[0]},...points.slice(1).map(point=>({type:'line' as const,point}))];
const line=(id:string,a:Point2D,b:Point2D):CadHarvestedPath=>({
 id,strokeWidth:.308,strokeColor:'#000000',paintingOp:'stroke',
 clips:[{rule:'nonzero',subpaths:[{points:frame,isClosed:true,operations:[...ops(frame),{type:'close'}]}]}],
 subpaths:[{points:[a,b],isClosed:false,operations:ops([a,b])}],
});
const route=(id='route',a=origin,b=tip):Route=>({id,kind:'centerline',sourceIds:['pipe'],curve:{kind:'line',line:{a,b}}});
const label=(id='text',text='3,800 mm',center=p(112,46),width=18):CadTextAnchor=>({
 id,text,x:center.x-width/2,y:center.y-4,width,height:8,fontSize:7,angleRad:0,
});
const paths=()=>[
 line('baseline-left',p(62,46),p(102,46)),line('baseline-right',p(122,46),p(162,46)),
 line('witness-left',origin,p(62,46)),line('witness-right',tip,p(162,46)),
];
function result(nativePaths=paths(),text=[label()],routes=[route()],view:'isometric'|'plan'='isometric'):RegionResult{
 const input={documentId:'d',revision:'r',region:{id:'r',name:'Dimension',pageNumber:1,view,
  scale:'nts' as const,lines:'centerline' as const,rect:{x:0,y:0,width:225,height:180}}};
 return {acquired:{input,paths:nativePaths,text,ocr:[],raster:[],notes:[]},profile:profileForRegion(input.region),
  routes,remainingPathIds:[],notes:[]};
}
describe('source-backed split ISO dimensions',()=>{
 it('associates only the printed value and retains both baseline and shifted extension IDs',()=>{
  const matches=findDimensionCandidates(result());
  expect(matches).toHaveLength(1);
  expect(matches[0]).toMatchObject({valueMm:3800,labelId:'text',routeId:'route',offsetPt:21,endpointErrorPt:0,
   dimensionPathIds:['baseline-left/0','baseline-right/0'],witnessPathIds:['witness-left/0','witness-right/0']});
  expect(associateLengths(matches).lengths).toEqual({route:3800});
 });
 it('works under sheet rotation instead of assuming horizontal page axes',()=>{
  const angle=Math.PI/6,rotate=(q:Point2D)=>p(q.x*Math.cos(angle)-q.y*Math.sin(angle)+40,q.x*Math.sin(angle)+q.y*Math.cos(angle)-20);
  const inputs=paths().map(l=>line(l.id,rotate(l.subpaths[0].points[0]),rotate(l.subpaths[0].points[1])));
  const text={...label('turned','3800',rotate(p(112,46))),angleRad:angle};
  const matches=findDimensionCandidates(result(inputs,[text],[route('turned-route',rotate(origin),rotate(tip))]));
  expect(matches).toHaveLength(1);
  expect(matches[0].valueMm).toBe(3800);
  expect(matches[0].offsetPt).toBeCloseTo(21);
 });
 it('abstains if one side, either real intersection, collinearity, or equal shift is missing',()=>{
  const [left,right,w1,w2]=paths();
  for(const scenario of [
   [left,right,w1],
   [left,right,w1,line('short',tip,p(152,41))],
   [left,right,w1,line('floating',p(141,34),p(162,46))],
   [left,line('skew',p(122,47.8),p(162,46)),w1,w2],
   [left,line('mismatch-base',p(122,46),p(150,46)),w1,line('unequal',tip,p(150,46))],
   [left,{...right,clips:[{...right.clips![0],rule:'evenodd' as const}]},w1,w2],
  ])expect(findDimensionCandidates(result(scenario))).toEqual([]);
 });
 it('abstains on an arbitrary wide gap, intervening baseline, competing label/witness, or second route',()=>{
  const [left,right,w1,w2]=paths();
  expect(findDimensionCandidates(result([line('too-far-left',p(62,46),p(85,46)),
   line('too-far-right',p(139,46),p(162,46)),w1,w2]))).toEqual([]);
  expect(findDimensionCandidates(result([left,right,w1,w2,line('overprint',p(105,46),p(119,46))]))).toEqual([]);
  expect(findDimensionCandidates(result(paths(),[label(),label('other','NOTE',p(116,46))]))).toEqual([]);
  expect(findDimensionCandidates(result([...paths(),line('other-witness',p(26,25),p(63,46))]))).toEqual([]);
  expect(findDimensionCandidates(result(paths(),[label()],[route(),route('second-route',p(25.3,25),p(125.3,25))]))).toEqual([]);
 });
 it('leaves continuous orthogonal plan matching unchanged and does not apply the split matcher to plans',()=>{
  expect(findDimensionCandidates(result(paths(),[label()],[route()],'plan'))).toEqual([]);
  const matches=findDimensionCandidates(result([line('plan-baseline',p(25,46),p(125,46)),
   line('plan-left',origin,p(25,46)),line('plan-right',tip,p(125,46))],[label('plan','3800',p(75,46))],[route()],'plan'));
  expect(matches).toHaveLength(1);
  expect(matches[0]).toMatchObject({valueMm:3800,dimensionPathId:'plan-baseline/0'});
  expect(matches[0].witnessPathIds).toBeUndefined();
 });
 it('matches actual acquired PDF lines and positioned text under a retained frame clip',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([225,180]),font=await pdf.embedFont(StandardFonts.Helvetica);
  page.pushOperators(rectangle(0,0,225,180),clip(),endPath(),setLineWidth(.308));
  for(const path of paths()){
   const [a,b]=path.subpaths[0].points;
   page.pushOperators(moveTo(a.x,180-a.y),lineTo(b.x,180-b.y),stroke());
  }
  const value='3,800',size=8;
  page.drawText(value,{x:112-font.widthOfTextAtSize(value,size)/2,y:180-50,size,font});
  const doc=await getDocument({data:(await pdf.save()).slice(),verbosity:0,disableFontFace:true,useSystemFonts:true}).promise;
  try{
   const base=result();
   const acquired=await acquireRegion(await doc.getPage(1),base.acquired.input,base.profile);
   expect(acquired.paths).toHaveLength(4);
   expect(acquired.paths.every(q=>q.clips?.length===1)).toBe(true);
   expect(acquired.text.map(t=>t.text)).toEqual([value]);
   const matches=findDimensionCandidates({...base,acquired});
   expect(matches).toHaveLength(1);
   expect(matches[0]).toMatchObject({valueMm:3800,offsetPt:21});
  }finally{await doc.destroy();}
 });
});
