import {describe,expect,it} from 'vitest';
import type {Route} from './contracts';
import {reconcileRasterWithNative,sourceOfEngineeringRoute} from './rasterAttribution';
import {rasterRoutes} from './representation';

const pt=(x:number,y:number)=>({x,y});
const evidence=(id:string,x0:number,x1:number,y=0):Route=>({
  id,kind:'thick-stroke',curve:{kind:'line',line:{a:pt(x0,y),b:pt(x1,y)}},
  sourceIds:[id],sourceIntervals:[{pathId:id,segmentIndex:0,t0:0,t1:1}],graphicalWidthPt:8,
});
const trace=(id:string,x0:number,y0:number,x1:number,y1:number)=>rasterRoutes([
  {id,points:[pt(x0,y0),pt(x1,y1)],graphicalWidthPt:4},
])[0];

describe('native and raster acquisition ownership',()=>{
  it('suppresses duplicate raster, retaining native object identity and its original paint ownership',()=>{
    const native=evidence('pdf-stroke',20,80);
    const raster=trace('raster/1',80,.25,20,.25);
    const replay=reconcileRasterWithNative([native],[raster],2);
    expect(replay.routes).toEqual([native]);
    expect(replay.routes[0]).toBe(native);
    expect(replay.attribution).toMatchObject({nativeCandidates:1,rasterCandidates:1,coveredRasterCandidates:1});
  });

  it('subtracts only physically overlapping raster intervals, leaving both tails and independent gaps',()=>{
    const native=[evidence('first',20,40),evidence('second',60,80)];
    const raster=trace('raster/0',0,.1,100,.1);
    const {routes,attribution}=reconcileRasterWithNative(native,[raster],2);
    expect(routes.slice(0,2)).toEqual(native);
    const tails=routes.slice(2);
    expect(tails.map(t=>t.curve)).toEqual([
      {kind:'line',line:{a:pt(0,.1),b:pt(20,.1)}},
      {kind:'line',line:{a:pt(40,.1),b:pt(60,.1)}},
      {kind:'line',line:{a:pt(80,.1),b:pt(100,.1)}},
    ]);
    expect(tails.map(t=>t.sourceIntervals?.[0])).toEqual([
      {pathId:'raster/0',segmentIndex:0,t0:0,t1:.2},
      {pathId:'raster/0',segmentIndex:0,t0:.4,t1:.6},
      {pathId:'raster/0',segmentIndex:0,t0:.8,t1:1},
    ]);
    expect(tails.every(t=>sourceOfEngineeringRoute(t)==='raster')).toBe(true);
    expect(attribution.trimmedRasterCandidates).toBe(1);
  });

  it('does not absorb a parallel stroke or crossing merely because it lies within the plotted stroke width',()=>{
    const native=evidence('pdf-stroke',0,100);
    const parallel=trace('raster/0',10,.9,90,.9);
    const crossing=trace('raster/1',50,-3,50,3);
    const {routes,attribution}=reconcileRasterWithNative([native],[parallel,crossing],4);
    expect(routes.slice(1).map(t=>t.id)).toEqual([parallel.id,crossing.id]);
    expect(attribution.retainedRasterCandidates).toBe(2);
    expect(attribution.coveredRasterCandidates).toBe(0);
  });

  it('matches close, aligned evidence on a bounded native curve without replacing its control points',()=>{
    const native:Route={...evidence('cubic',0,20),curve:{kind:'cubic',cubic:{
      p0:pt(0,0),p1:pt(5,.05),p2:pt(15,.05),p3:pt(20,0),
    }}};
    const result=reconcileRasterWithNative([native],[trace('raster/0',2,.1,18,.1)],1.5);
    expect(result.attribution.coveredRasterCandidates).toBe(1);
    expect(result.routes[0]).toBe(native);
  });

  it('leaves an ambiguous compound tail unsplit rather than manufacturing source intervals',()=>{
    const raster=trace('raster/0',0,0,100,0);
    const paired:Route={...raster,kind:'paired-boundary',sourceIntervals:[
      ...raster.sourceIntervals!,{pathId:'raster/1',segmentIndex:0,t0:0,t1:1},
    ]};
    const result=reconcileRasterWithNative([evidence('native',30,80)],[paired],1);
    expect(result.routes[1].curve).toEqual(paired.curve);
    expect(result.routes[1].sourceIntervals).toEqual(paired.sourceIntervals);
    expect(result.attribution).toMatchObject({ambiguousRasterCandidates:1,retainedRasterCandidates:1});
  });

  it('recognizes new and older raster route indicators, without changing project format',()=>{
    expect(sourceOfEngineeringRoute({...evidence('drawn',10,20),sourceIds:[]})).toBe('authored');
    expect(sourceOfEngineeringRoute({...evidence('mixed',10,20),sourceIds:['pdf','raster/0/0']})).toBe('mixed');
    expect(sourceOfEngineeringRoute({...evidence('pair',10,20),sourceIds:['raster/1/0','raster/0/0']})).toBe('raster');
  });
});
