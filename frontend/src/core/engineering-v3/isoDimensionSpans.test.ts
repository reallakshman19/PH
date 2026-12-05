import {describe,expect,it} from 'vitest';
import {PDFDocument,StandardFonts,clip,endPath,lineTo,moveTo,rectangle,setLineWidth,stroke} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist';
import type {CadHarvestedPath,CadTextAnchor,Point2D} from '../cad-geometry/types';
import {acquireRegion} from './acquisition';
import {profileForRegion,type RegionResult,type Route} from './contracts';
import {associateLengths,findDimensionCandidates,findIsoDimensionSpans} from './dimensions';

const p=(x:number,y:number)=>({x,y});
const frame=[p(0,0),p(230,0),p(230,175),p(0,175)];
const line=(id:string,a:Point2D,b:Point2D):CadHarvestedPath=>({
 id,strokeWidth:.308,strokeColor:'#000000',paintingOp:'stroke',clips:[{rule:'nonzero',subpaths:[{
  points:frame,isClosed:true,operations:[{type:'move',point:frame[0]},...frame.slice(1).map(point=>({type:'line' as const,point})),{type:'close'}],
 }]}],subpaths:[{points:[a,b],isClosed:false,operations:[{type:'move',point:a},{type:'line',point:b}]}],
});
const inputPaths=()=>[
 line('first',p(50,50),p(105,50)),line('second',p(105,50),p(160,50)),
 line('left-ink',p(50,50),p(20,32)),line('right-ink',p(160,50),p(140,38)),
];
const text=(id='native',text='337',x=99,y=40):CadTextAnchor=>({id,text,x,y,width:12,height:8,fontSize:8,angleRad:0});
const route=(id:string,a:Point2D,b:Point2D):Route=>({id,kind:'centerline',sourceIds:[id],curve:{kind:'line',line:{a,b}}});
function scene(paths=inputPaths(),labels=[text()],view:'isometric'|'plan'='isometric'):RegionResult{
 const input={documentId:'many-runs',revision:'drawn',region:{id:'r',name:'Span',pageNumber:1,view,
  scale:'nts' as const,lines:'centerline' as const,rect:{x:0,y:0,width:230,height:175}}};
 const routes=[route('painted-left',p(8,25),p(52,25)),route('painted-right',p(65,25),p(115,25))];
 return {acquired:{input,paths,text:labels,ocr:[],raster:[],notes:[]},profile:profileForRegion(input.region),routes,remainingPathIds:[],notes:[]};
}

describe('ISO baseline span evidence that remains independent of route dimensions',()=>{
 it('keeps abutting source strokes, offset printed text, and both finite shortened witness rays',()=>{
  const result=scene(),spans=findIsoDimensionSpans(result);
  expect(spans).toHaveLength(1);
  expect(spans[0]).toMatchObject({labelId:'native',printedText:'337',baselineSegmentIds:['first/0','second/0'],
   baselineStart:p(50,50),baselineEnd:p(160,50),witnesses:[
    {sourceSegmentId:'left-ink/0',baselinePoint:p(50,50),observedEnd:p(20,32)},
    {sourceSegmentId:'right-ink/0',baselinePoint:p(160,50),observedEnd:p(140,38)},
   ]});
  expect(spans[0].printedUnit).toBeUndefined();
  expect(spans[0]).not.toHaveProperty('routeId');
  expect(spans[0]).not.toHaveProperty('valueMm');
  expect(spans[0].witnesses[0].direction.x).toBeCloseTo(-30/Math.hypot(30,18));
  expect(spans[0].witnesses[0].direction.y).toBeCloseTo(-18/Math.hypot(30,18));
  expect(spans[0].witnesses[1].direction.x).toBeCloseTo(spans[0].witnesses[0].direction.x);
  expect(spans[0].witnesses[1].direction.y).toBeCloseTo(spans[0].witnesses[0].direction.y);
  expect(associateLengths(findDimensionCandidates(result)).lengths).toEqual({});
 });
 it('retains only explicitly printed units and independently preserves the split-pen matcher',()=>{
  expect(findIsoDimensionSpans(scene(inputPaths(),[text('explicit','337 mm')]))[0].printedUnit).toBe('mm');
  const split=[line('split-a',p(50,50),p(98,50)),line('split-b',p(112,50),p(160,50)),
   line('full-left',p(20,32),p(50,50)),line('full-right',p(130,32),p(160,50))];
  const s=scene(split,[text()]);
  s.routes=[route('complete',p(20,32),p(130,32))];
  expect(findIsoDimensionSpans(s)).toEqual([]);
  expect(associateLengths(findDimensionCandidates(s)).lengths).toEqual({complete:337});
  expect(findIsoDimensionSpans(scene(inputPaths(),[text()],'plan'))).toEqual([]);
 });
 it('does not invent baseline continuity or a second observed ray',()=>{
  const [first,second,left,right]=inputPaths();
  for(const paths of [
   [first,second,left],
   [first,line('not-touching',p(113,50),p(160,50)),left,right],
   [first,{...second,strokeColor:'#ff0000'},left,right],
   [first,line('skewed',p(105,50),p(160,51)),left,right],
   [first,second,left,line('short-of-baseline',p(159,49.4),p(145,41))],
   [first,second,left,line('not-parallel-ray',p(160,50),p(135,39))],
   [first,second,left,line('opposite-ray',p(160,50),p(180,62))],
  ])expect(findIsoDimensionSpans(scene(paths))).toEqual([]);
 });
 it('holds competing baseline, witness, and text ownership without choosing the nearest match',()=>{
  const paths=inputPaths(),offset=[line('second-first',p(50,38),p(105,38)),line('second-last',p(105,38),p(160,38)),
   line('second-left',p(50,38),p(20,20)),line('second-right',p(160,38),p(140,26))];
  expect(findIsoDimensionSpans(scene(paths,[text(),text('note','NOTE',102,40)]))).toEqual([]);
  expect(findIsoDimensionSpans(scene([...paths,line('duplicate-ink',p(50,50),p(20,32))]))).toEqual([]);
  expect(findIsoDimensionSpans(scene([...paths,line('competing-part',p(105,50),p(155,50))]))).toEqual([]);
  expect(findIsoDimensionSpans(scene(offset))).toHaveLength(1);
  expect(findIsoDimensionSpans(scene([...paths,...offset]))).toEqual([]);
 });
 it('collects the evidence from real acquired PDF operators, not only preconstructed geometry',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([230,175]),font=await pdf.embedFont(StandardFonts.Helvetica);
  page.pushOperators(rectangle(0,0,230,175),clip(),endPath(),setLineWidth(.308));
  for(const path of inputPaths()){
   const [a,b]=path.subpaths[0].points;
   page.pushOperators(moveTo(a.x,175-a.y),lineTo(b.x,175-b.y),stroke());
  }
  page.drawText('337',{x:100,y:175-45,size:8,font});
  const task=getDocument({data:(await pdf.save()).slice(),verbosity:0,disableFontFace:true,useSystemFonts:true});
  const doc=await task.promise;
  try{
   const base=scene();
   const acquired=await acquireRegion(await doc.getPage(1),base.acquired.input,base.profile);
   const spans=findIsoDimensionSpans({...base,acquired});
   expect(spans).toHaveLength(1);
   expect(spans[0]).toMatchObject({printedText:'337',baselineStart:p(50,50),baselineEnd:p(160,50)});
   expect(spans[0].witnesses.map(w=>w.observedEnd)).toEqual([p(20,32),p(140,38)]);
  }finally{await doc.destroy();}
 });
});
