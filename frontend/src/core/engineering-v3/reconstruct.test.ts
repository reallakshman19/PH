import {describe,it,expect} from 'vitest';
import type {CadHarvestedPath,Point2D} from '../cad-geometry/types';
import type {AcquiredRegion} from './contracts';
import {profileForRegion} from './contracts';
import {clipCurve} from './geometry';
import {reconstructRegion} from './reconstruct';
import {emptyProject,putRegion,regionKey,editRoute,regionRoutes,reprocess} from './project';
const pt=(x:number,y:number):Point2D=>({x,y});
function line(id:string,a:Point2D,b:Point2D,width=.5):CadHarvestedPath{
  return {id,strokeWidth:width,paintingOp:'stroke',subpaths:[{points:[a,b],isClosed:false,operations:[{type:'move',point:a},{type:'line',point:b}]}]};
}
function scene(paths:CadHarvestedPath[]):AcquiredRegion{
  return {input:{documentId:'doc',revision:'r1',region:{id:'region',name:'pipe',pageNumber:1,view:'plan',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths,text:[],ocr:[],raster:[],notes:[]};
}
describe('V3 isolated representation reconstruction',()=>{
  it('clips crossing lines and preserves original source',()=>{
    const a=scene([line('a',pt(-10,20),pt(110,20))]);
    const r=reconstructRegion(a,profileForRegion(a.input.region));
    expect(r.routes[0].curve).toEqual({kind:'line',line:{a:pt(0,20),b:pt(100,20)}});
    expect(a.paths[0].subpaths[0].points[0]).toEqual(pt(-10,20));
  });
  it('pairs OD boundaries to one centerline, retaining graphical width only',()=>{
    const a=scene([line('a',pt(10,20),pt(90,20)),line('b',pt(90,30),pt(10,30))]);
    const r=reconstructRegion(a,{...profileForRegion(a.input.region),representation:'pipe-od'});
    expect(r.routes).toHaveLength(1);
    expect(r.routes[0]).toMatchObject({graphicalWidthPt:10,curve:{kind:'line',line:{a:pt(10,25),b:pt(90,25)}}});
  });
  it('recovers native thick stroke without raster conversion',()=>{
    const a=scene([line('a',pt(10,20),pt(90,20),8)]);
    expect(reconstructRegion(a,{...profileForRegion(a.input.region),representation:'thick-line'}).routes[0]).toMatchObject({kind:'thick-stroke',graphicalWidthPt:8});
  });
  it('does not count a coincident dashed centerline as a second route in mixed mode',()=>{
    const a=scene([line('a',pt(10,20),pt(90,20)),line('b',pt(10,30),pt(90,30)),{...line('c',pt(10,25),pt(90,25)),dashArray:[3,2]}]);
    const r=reconstructRegion(a,{...profileForRegion(a.input.region),representation:'mixed'});
    expect(r.routes).toHaveLength(1);
    expect(r.routes[0].sourceIds).toHaveLength(3);
  });
  it('pairs a fragmented OD wall against a continuous wall',()=>{
    const a=scene([line('a',pt(10,20),pt(50,20)),line('b',pt(50,20),pt(90,20)),line('c',pt(10,30),pt(90,30))]);
    const r=reconstructRegion(a,{...profileForRegion(a.input.region),representation:'pipe-od'});
    expect(r.routes).toHaveLength(1);
    expect(r.routes[0].sourceIds).toHaveLength(3);
    expect(r.routes[0].curve).toEqual({kind:'line',line:{a:pt(10,25),b:pt(90,25)}});
  });
  it('pairs raster OD traces rather than counting each wall as a pipe',()=>{
    const a={...scene([]),raster:[{id:'r1',points:[pt(10,20),pt(90,20)]},{id:'r2',points:[pt(10,30),pt(90,30)]}]};
    const r=reconstructRegion(a,{...profileForRegion(a.input.region),representation:'pipe-od'});
    expect(r.routes).toHaveLength(1);
    expect(r.routes[0].graphicalWidthPt).toBe(10);
  });
  it('does not mix hybrid raster ownership into native reconstruction',()=>{
    const input={...scene([line('native-pipe',pt(20,20),pt(80,20))]),raster:[
      {id:'raster/0',points:[pt(20,20.15),pt(80,20.15)]},
      {id:'raster/1',points:[pt(20,30),pt(80,30)]},
    ]};
    const result=reconstructRegion(input,{...profileForRegion(input.input.region),source:'hybrid'});
    expect(result.routes).toHaveLength(2);
    const native=result.routes.find(route=>route.kind==='centerline')!;
    const raster=result.routes.find(route=>route.acquisitionSource==='raster')!;
    expect(native.sourceIntervals?.map(iv=>iv.pathId)).toEqual(['native-pipe']);
    expect(raster.sourceIntervals?.map(iv=>iv.pathId)).toEqual(['raster/1']);
    expect(result.rasterAttribution?.coveredRasterCandidates).toBe(1);
    expect(result.acquired.raster).toHaveLength(2);
  });
  it('uses the configured stroke-width floor in raster-only thick-line mode and retains the original traces',()=>{
    const a={...scene([]),raster:[
      {id:'pipe',points:[pt(10,20),pt(90,20)],graphicalWidthPt:2},
      {id:'arrow-leader',points:[pt(10,40),pt(90,40)],graphicalWidthPt:.75},
      {id:'unknown',points:[pt(10,60),pt(90,60)]},
      {id:'invalid',points:[pt(10,80),pt(90,80)],graphicalWidthPt:Infinity},
    ]};
    const profile=profileForRegion(a.input.region);
    const result=reconstructRegion(a,{...profile,view:'isometric',representation:'thick-line'});
    expect(result.routes.map(r=>r.sourceIds)).toEqual([['pipe/0']]);
    expect(result.acquired.raster).toBe(a.raster);
    expect(result.notes).toContainEqual(expect.stringContaining('3 raster traces below the 2.00 pt'));
    expect(reconstructRegion(a,{...profile,representation:'centerline'}).routes).toHaveLength(4);
  });
  it('does not use a full-width raster pass to bridge a masked drafting mark or a visible gap',()=>{
    const a={...scene([]),raster:[
      {id:'left',points:[pt(10,20),pt(43,20)],graphicalWidthPt:3},
      {id:'right',points:[pt(48,20),pt(90,20)],graphicalWidthPt:3},
      {id:'heavy-symbol',points:[pt(20,70),pt(32,70)],graphicalWidthPt:3},
    ]};
    const result=reconstructRegion(a,{...profileForRegion(a.input.region),view:'isometric',representation:'thick-line',
      excludedRects:[{x:18,y:65,width:17,height:10}]});
    expect(result.routes.map(r=>r.sourceIds)).toEqual([['left/0'],['right/0']]);
    expect(result.routes.map(r=>r.curve)).toEqual([
      {kind:'line',line:{a:pt(10,20),b:pt(43,20)}},{kind:'line',line:{a:pt(48,20),b:pt(90,20)}}]);
    expect(result.acquired.raster).toHaveLength(3);
  });
  it('does not infer a pipe tee from a raster ISO terminal touching the middle of another route',()=>{
    const a={...scene([]),raster:[
      {id:'header',points:[pt(10,40),pt(90,40)],graphicalWidthPt:3},
      {id:'projected-end',points:[pt(50,10),pt(50,40)],graphicalWidthPt:3},
    ]};
    const profile={...profileForRegion(a.input.region),representation:'thick-line' as const};
    const result=reconstructRegion(a,{...profile,view:'isometric'});
    expect(result.routes.map(r=>r.sourceIds)).toEqual([['header/0'],['projected-end/0']]);
    expect(result.routes[0].curve).toEqual({kind:'line',line:{a:pt(10,40),b:pt(90,40)}});
  });
  it('keeps explicitly layered dimensions out of OD pairing but retains their source geometry',()=>{
    const a=scene([line('a',pt(10,20),pt(90,20)),line('b',pt(10,30),pt(90,30)),{...line('d',pt(10,22),pt(90,22)),layerName:'P-DIM'}]);
    const profile={...profileForRegion(a.input.region),representation:'pipe-od' as const};
    const r=reconstructRegion(a,profile);
    expect(r.routes).toHaveLength(1);expect(r.routes[0].graphicalWidthPt).toBe(10);
    expect(r.draftingPathIds).toEqual(['d']);expect(r.remainingPathIds).toContain('d');
    expect(reconstructRegion(a,{...profile,drafting:'include'}).draftingPathIds).toEqual([]);
  });
  it('pairs concentric analytic elbow outlines without flattening',()=>{
    const arc=(id:string,r:number):CadHarvestedPath=>({id,strokeWidth:.5,paintingOp:'stroke',subpaths:[],analytic:{center:pt(50,50),rx:r,ry:r,rotation:0,start:0,sweep:Math.PI/2}});
    const a=scene([arc('a',20),arc('b',30)]);
    const result=reconstructRegion(a,{...profileForRegion(a.input.region),representation:'pipe-od'});
    expect(result.routes).toHaveLength(1);
    expect(result.routes[0].curve).toMatchObject({kind:'ellipse',ellipse:{rx:25,ry:25}});
    expect(result.routes[0].graphicalWidthPt).toBe(10);
  });
  it('discovers a connected bow-tie valve from two native triangles',()=>{
    const triangle=(id:string,points:Point2D[]):CadHarvestedPath=>({id,strokeWidth:.5,paintingOp:'stroke',subpaths:[{points,isClosed:true,operations:[{type:'move',point:points[0]},...points.slice(1).map(point=>({type:'line' as const,point})),{type:'close'}]}]});
    const a=scene([line('pipe1',pt(10,50),pt(40,50)),line('pipe2',pt(60,50),pt(90,50)),
      triangle('valve1',[pt(50,50),pt(40,45),pt(40,55)]),triangle('valve2',[pt(50,50),pt(60,45),pt(60,55)])]);
    const r=reconstructRegion(a,profileForRegion(a.input.region));
    expect(r.routes.filter(r=>r.componentHint==='valve')).toHaveLength(1);
    expect(r.routes).toHaveLength(3);
    expect(r.remainingPathIds).toContain('valve1');
  });
  it('discovers transverse flange bars only with adjacent pipes and a named flange layer',()=>{
    const a=scene([line('pipe1',pt(10,50),pt(40,50)),line('pipe2',pt(44,50),pt(90,50)),
      {...line('flange1',pt(40,45),pt(40,55)),layerName:'P-FLANGE'},{...line('flange2',pt(44,45),pt(44,55)),layerName:'P-FLANGE'}]);
    const r=reconstructRegion(a,profileForRegion(a.input.region));
    expect(r.routes.filter(r=>r.componentHint==='flange')).toHaveLength(1);
    expect(r.routes).toHaveLength(3);
  });
  it('retains cubic curve type when clipping',()=>{
    const pieces=clipCurve({kind:'cubic',cubic:{p0:pt(-10,50),p1:pt(20,20),p2:pt(80,20),p3:pt(110,50)}},{x:0,y:0,width:100,height:100});
    expect(pieces).toHaveLength(1);
    const c=pieces[0];expect(c.kind).toBe('cubic');
    if(c.kind==='cubic'){expect(c.cubic.p0.x).toBeCloseTo(0);expect(c.cubic.p3.x).toBeCloseTo(100);}
  });
  it('reprocessing preserves manually changed route geometry for stable route ids',()=>{
    const a=scene([line('a',pt(10,20),pt(90,20))]),p=profileForRegion(a.input.region),r=reconstructRegion(a,p),key=regionKey(r);
    const proj=editRoute(putRegion(emptyProject(),r),key,r.routes[0].id,{curve:{kind:'line',line:{a:pt(10,22),b:pt(90,22)}}});
    expect(regionRoutes(reprocess(proj,key,{...p,view:'elevation'}).regions[key])[0].curve).toEqual({kind:'line',line:{a:pt(10,22),b:pt(90,22)}});
  });
});
