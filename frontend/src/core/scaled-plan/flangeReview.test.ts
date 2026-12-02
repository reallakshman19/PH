import { describe, expect, it } from 'vitest';
import type { Point2D } from '@/core/cad-geometry/types';
import type { SourceScenePath } from '@/core/cad-geometry/sourceScene';
import { arcPoint, fitElbowOutline, pairElbowOutlines } from './elbowReview';
import { assessFlangeEnd, confirmFlangeFace } from './flangeReview';
import type { SelectedOutline } from './straightCenterline';

const box={x:0,y:0,width:500,height:400};
const point=(x:number,y:number)=>({x,y});
const arc=(id:string,radius:number)=>fitElbowOutline(Array.from({length:21},(_,i)=>arcPoint({center:point(250,200),radius},-Math.PI/2+i*Math.PI/40)),id,'facets');
const pair=pairElbowOutlines(arc('inner',40),arc('outer',65),box);
const edge=(id:string,a:Point2D,b:Point2D):SelectedOutline=>({span:[a,b],pieceIds:[id],bandCount:1});
const edges=[
  edge('inner west',point(100,160),point(230,160)),edge('inner south',point(290,220),point(290,340)),
  edge('outer west',point(100,135),point(230,135)),edge('outer south',point(315,220),point(315,340)),
];
const path=(id:string,chains:Point2D[][],bounds:SourceScenePath['bounds']):SourceScenePath=>({
  id,paintingOp:'stroke',strokeWidth:.5,bounds,subpaths:chains.map(([first,...rest])=>({
    points:[first,...rest],isClosed:false,operations:[{type:'move',point:first},...rest.map(p=>({type:'line' as const,point:p}))],
  })),
});
function flange(id:string,tip:number,back:number,face:number,dy=0){
  const p=(x:number,y:number)=>point(x,y+dy);
  return path(id,[
    [p(back,128),p(face,128),p(face,167),p(back,167),p(back,128)],
    [p(tip,135),p(back,132)],[p(tip,160),p(back,163)],
  ],{x:Math.min(tip,face),y:128+dy,width:Math.abs(tip-face),height:39});
}
const a=flange('elbow flange',250,244,240),b=flange('straight flange',230,234,238);
const check=(paths:SourceScenePath[],outlines=edges,region=box)=>assessFlangeEnd(paths,pair,outlines,region,'start');
describe('explicit edge-on flange review',()=>{
  it('accepts two opposing closed rims and four contacts, only with unambiguous face clicks',()=>{
    const w=check([b,a],edges.slice().reverse()).witness;
    expect(w?.elbow.pathId).toBe(a.id);
    expect(w?.straight.pathId).toBe(b.id);
    expect(w?.matingGap).toBeCloseTo(2,6);
    expect(confirmFlangeFace(w!,'elbow',point(240,150),4)).toBe(true);
    expect(confirmFlangeFace(w!,'straight',point(238,150),4)).toBe(true);
    expect(confirmFlangeFace(w!,'straight',point(239,150),4)).toBe(false);
    expect(confirmFlangeFace(w!,'elbow',point(238,150),4)).toBe(false);
  });
  it('leaves no flange for aligned blanks, one-sided evidence or a nearby leader',()=>{
    expect(check([]).witness).toBeNull();
    expect(check([a]).witness).toBeNull();
    const falseFace=path('leader',[[point(238,128),point(238,168)]],b.bounds);
    expect(check([a,falseFace]).witness).toBeNull();
    expect(check([a,{...b,dashArray:[3,2]}]).witness).toBeNull();
  });
  it('does not select one of two plausible face sources',()=>{
    expect(check([{...a,id:'different source'},a,b]).reason).toMatch(/more than one/i);
  });
  it('rejects a shifted half, wrong-side walls, cut-off rim or missing shoulders',()=>{
    const shifted=flange('shifted',230,234,238,4);
    expect(check([a,shifted]).witness).toBeNull();
    expect(check([a,b],[edge('inward',point(250,160),point(380,160)),...edges.slice(1)]).witness).toBeNull();
    expect(check([a,b],edges,{...box,y:133,height:267}).witness).toBeNull();
    expect(check([a,{...b,subpaths:b.subpaths.slice(0,1)}]).witness).toBeNull();
  });
});
