import {describe,expect,it} from 'vitest';
import {PDFDocument,clip,endPath,rectangle,rgb} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist';
import type {CadHarvestedPath,CadPathSubpath,Point2D} from '../cad-geometry/types';
import {acquireRegion} from './acquisition';
import {profileForRegion,type AcquiredRegion} from './contracts';
import {recognizePipeSections} from './sectionRecognition';
import {dispatchRegionRecognition} from './regionDispatcher';
import {decodeArchive,encodeArchive,makeArchive,regionStorageKey} from './projectArchive';
import {captureRegionPresetSettings} from '../engineering-workspace/sourceRegionPresets';
import {duplicateSourceRegionDraft,parseSourceRegion} from '../engineering-workspace/sourceRegions';

const p=(x:number,y:number):Point2D=>({x,y});
function polygon(points:Point2D[]):CadPathSubpath{
 return {points,isClosed:true,operations:[{type:'move',point:points[0]},
  ...points.slice(1).map(point=>({type:'line' as const,point})),{type:'close'}]};
}
const frame=(left=0,right=200,top=0,bottom=160)=>polygon([p(left,top),p(right,top),p(right,bottom),p(left,bottom)]);
function circle(id:string,r:number,x=70,y=70,ry=r):CadHarvestedPath{
 const a=p(x+r,y),b=p(x,y+ry),c=p(x-r,y),d=p(x,y-ry),k=.5522847498307936,dx=k*r,dy=k*ry;
 return {id,paintingOp:'stroke',strokeWidth:.5,strokeColor:'#000000',clips:[{rule:'nonzero',subpaths:[frame()]}],
  subpaths:[{points:[a,b,c,d],isClosed:true,operations:[
   {type:'move',point:a},{type:'curve',p1:p(x+r,y+dy),p2:p(x+dx,y+ry),p3:b},
   {type:'curve',p1:p(x-dx,y+ry),p2:p(x-r,y+dy),p3:c},
   {type:'curve',p1:p(x-r,y-dy),p2:p(x-dx,y-ry),p3:d},
   {type:'curve',p1:p(x+dx,y-ry),p2:p(x+r,y-dy),p3:a},{type:'close'},
  ]}]};
}
function scene(paths:CadHarvestedPath[],rect={x:0,y:0,width:200,height:160}):AcquiredRegion{
 return {input:{documentId:'fixture',revision:'r',region:{id:'section',name:'Pipe cut',pageNumber:1,view:'plan',scale:'nts',lines:'unknown',rect}},
  paths,text:[],ocr:[],raster:[],notes:[]};
}
function read(paths:CadHarvestedPath[]){
 const s=scene(paths);return recognizePipeSections(s,profileForRegion(s.input.region));
}

describe('explicit section region native circle geometry',()=>{
 it('returns proven sheet-only radii and source identity for full concentric cubic rings',()=>{
  const s=scene([circle('outer',24),circle('inner',17)]),before=JSON.stringify(s);
  const r=recognizePipeSections(s,profileForRegion(s.input.region));
  expect(r).toMatchObject({status:'supported',diagnostics:[],candidates:[{
   center:p(70,70),provenance:'native-vector-concentric-outlines',
   outer:{sourcePathId:'outer',subpathIndex:0,radiusPt:24,curveBasis:'cubic-loop'},
   inner:{sourcePathId:'inner',subpathIndex:0,radiusPt:17,curveBasis:'cubic-loop'},
  }]});
  expect(r.candidates[0].outer.radialErrorBoundPt).toBeGreaterThan(0);
  expect(r.candidates[0]).not.toHaveProperty('bore');
  expect(r.candidates[0]).not.toHaveProperty('material');
  expect(JSON.stringify(s)).toBe(before);
 });
 it('also handles explicit analytic circles and two distinct native subpaths in one paint object',()=>{
  const outer=circle('analytic',24),inner=circle('inner',17);
  outer.analytic={center:p(70,70),rx:24,ry:24,start:0,rotation:.4,sweep:Math.PI*2};
  expect(read([outer,inner]).candidates[0].outer.curveBasis).toBe('analytic');
  const compound={...circle('both',24),subpaths:[...circle('outer',24).subpaths,...inner.subpaths]};
  const matches=read([compound]).candidates;
  expect(matches).toHaveLength(1);
  expect(matches[0]).toMatchObject({outer:{sourcePathId:'both',subpathIndex:0},inner:{sourcePathId:'both',subpathIndex:1}});
 });
 it('rejects partial arcs, explicit chord closures, elliptical shapes, and offset rings',()=>{
  const partial=circle('arc',17);
  partial.subpaths[0].operations.splice(-2);
  partial.subpaths[0].isClosed=false;
  const chord=circle('chord',17);
  chord.subpaths[0].operations.splice(-2,1); // final close draws a straight continuation
  for(const inner of [partial,chord,circle('ellipse',17,70,70,12),circle('offset',17,70.8,70)]){
   const r=read([circle('outer',24),inner]);
   expect(r.status).toBe('unresolved');
   expect(r.candidates).toEqual([]);
   expect(r.diagnostics.length).toBeGreaterThan(0);
  }
 });
 it('holds uncertain source/crop clipping even when the nominal nominal center is in bounds',()=>{
  const o=circle('outer',24),i=circle('inner',17);
  for(const clip of [{rule:'nonzero' as const,subpaths:[frame(47)]},{rule:'evenodd' as const,subpaths:[frame()]}]){
   const r=read([{...o,clips:[clip]},i]);
   expect(r.candidates).toEqual([]);
   expect(r.diagnostics).toContainEqual({code:'clip-or-crop-uncertain',sourcePathIds:['outer']});
  }
  const s=scene([o,i],{x:46,y:0,width:130,height:160});
  expect(recognizePipeSections(s,profileForRegion(s.input.region)).candidates).toEqual([]);
 });
 it('holds triple/duplicate outlines, bordered symbols, instrument layers and text inside rings',()=>{
  const outer=circle('outer',24),inner=circle('inner',17);
  expect(read([outer,inner,circle('third',11)]).candidates).toEqual([]);
  expect(read([outer,inner,circle('duplicate',17)]).candidates).toEqual([]);
  const symbol:CadHarvestedPath={...inner,id:'glyph',subpaths:[polygon([p(65,66),p(73,66),p(73,73),p(65,73)])]};
  expect(read([outer,inner,symbol]).candidates).toEqual([]);
  expect(read([{...outer,layerName:'Instrumentation'},inner]).candidates).toEqual([]);
  const s=scene([outer,inner]);
  s.text=[{id:'PT',text:'PT',x:64,y:67,width:12,height:6,fontSize:6,angleRad:0}];
  const r=recognizePipeSections(s,profileForRegion(s.input.region));
  expect(r.candidates).toEqual([]);
  expect(r.diagnostics).toContainEqual({code:'competing-symbol-evidence',sourcePathIds:['inner','outer']});
  const independent=read([outer,inner,circle('another-outer',21,139,90),circle('another-inner',15,139,90)]);
  expect(independent.candidates).toHaveLength(2);
 });
 it('works on actual acquired cubic PDF operators, retaining a non-cutting native frame clip',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,160]);
  page.pushOperators(rectangle(0,0,200,160),clip(),endPath());
  for(const size of [24,17])page.drawCircle({x:70,y:90,size,borderWidth:.5,borderColor:rgb(0,0,0)});
  const doc=await getDocument({data:(await pdf.save()).slice(),verbosity:0}).promise;
  try{
   const {input}=scene([]),profile=profileForRegion(input.region);
   const s=await acquireRegion(await doc.getPage(1),input,profile);
   expect(s.paths).toHaveLength(2);
   expect(s.paths.every(q=>q.clips?.length===1&&q.paintingOp==='stroke')).toBe(true);
   const r=recognizePipeSections(s,profile);
   expect(r.status).toBe('supported');
   expect(r.candidates).toHaveLength(1);
   expect(r.candidates[0].center).toEqual(p(70,70));
   expect(r.candidates[0].outer.radiusPt).toBeCloseTo(24);
   expect(r.candidates[0].inner.radiusPt).toBeCloseTo(17);
  }finally{await doc.destroy();}
 });
 it('keeps section, plan and ISO settings independent and does not recognize an unconfirmed look-alike',async()=>{
  const s=scene([circle('outer',24),circle('inner',17)]);
  const base=s.input.region;
  const run=(view:'section'|'plan'|'isometric',confirmed=false)=> {
   const region={...base,id:'region-00000000-0000-4000-8000-00000000000'+(['section','plan','isometric'].indexOf(view)+1),view,recognition:{purpose:'piping' as const,representation:'centerline' as const,sectionCutConfirmed:confirmed}};
   const acquired={...s,input:{...s.input,region}};
   return dispatchRegionRecognition({documentId:'fixture',revisionId:'r',region,acquiredOverride:acquired});
  };
  const section=await run('section',true);
  const wrong=await run('section');
  const plan=await run('plan');
  const iso=await run('isometric');
  expect(section.profile.primaryEngine).toBe('section-v3');
  expect(section.regionResult?.section?.candidates).toHaveLength(1);
  expect(section.regionResult?.routes).toEqual([]);
  expect(wrong.recognitionKey).not.toBe(section.recognitionKey);
  expect(wrong.regionResult?.section).toBeUndefined();
  expect(wrong.regionResult?.routes).toEqual([]);
  expect(plan.regionResult?.profile.view).toBe('plan');
  expect(iso.regionResult?.profile.view).toBe('isometric');
  expect(plan.regionResult?.section).toBeUndefined();
  expect(iso.regionResult?.section).toBeUndefined();
  const session=section.session!;
  const key=regionStorageKey(session.present.base);
  const restored=decodeArchive(encodeArchive(makeArchive('fixture',new Map([[key,session]])))).archive;
  expect(restored.regions[0].document.base.section?.candidates).toHaveLength(1);
  expect(restored.regions[0].document.base.profile.view).toBe('section');
  const marked=session.present.base.acquired.input.region;
  expect(parseSourceRegion(marked).recognition?.sectionCutConfirmed).toBe(true);
  expect(captureRegionPresetSettings(marked).recognition).not.toHaveProperty('sectionCutConfirmed');
  expect(duplicateSourceRegionDraft(marked).recognition?.sectionCutConfirmed).toBeUndefined();
 });

});
