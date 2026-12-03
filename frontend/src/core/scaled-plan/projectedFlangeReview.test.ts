import {describe,expect,it} from 'vitest';
import type {Point2D} from '@/core/cad-geometry/types';
import type {SourceScenePath} from '@/core/cad-geometry/sourceScene';
import { arcPoint,fitElbowOutline,pairElbowOutlines } from './elbowReview';
import { assessProjectedFlange } from './projectedFlangeReview';
import type {SelectedOutline} from './straightCenterline';

const box={x:0,y:0,width:500,height:400};
const q=(x:number,y:number)=>({x,y});
const arc=(id:string,radius:number)=>fitElbowOutline(Array.from({length:21},(_,i)=>arcPoint({center:q(250,200),radius},-Math.PI/2+i*Math.PI/40)),id,'facets');
const pair=pairElbowOutlines(arc('inner',40),arc('outer',65),box);
const edge=(id:string,a:Point2D,b:Point2D):SelectedOutline=>({span:[a,b],pieceIds:[id],bandCount:1});
const edges=[edge('iw',q(100,160),q(230,160)),edge('is',q(290,220),q(290,340)),
  edge('ow',q(100,135),q(230,135)),edge('os',q(315,220),q(315,340))];
function rim(id:string,y:number,bow=12,half=20):SourceScenePath{
  const x=302.5, a=q(x-half,y), b=q(x+half,y);
  return {id,paintingOp:'stroke',strokeWidth:.5,layerName:'rim',
    bounds:{x:x-half,y,width:half*2,height:bow},
    subpaths:[{isClosed:false,points:[a,b],operations:[
      {type:'move',point:a},{type:'curve',p1:q(x-half/2,y+bow),p2:q(x+half/2,y+bow),p3:b},
    ]}],
  };
}
const use=(paths:SourceScenePath[],region=box)=>assessProjectedFlange(paths,pair,edges,region,'end');
describe('projected drawn flange evidence',()=>{
  it('reports a consistent pair and a page-space offset, not a connection',()=>{
    const a=rim('front',202),b=rim('back',207),r=use([b,a]);
    expect(r.pairs).toHaveLength(1);
    expect(r.pairs[0].first.pathId).toBe(a.id);
    expect(r.pairs[0].minOffset).toBeCloseTo(5,6);
    expect(r.pairs[0].maxOffset).toBeCloseTo(5,6);
    expect(r).not.toHaveProperty('connector');
  });
  it('retains two distinct alternative matches rather than choosing one',()=>{
    const r=use([rim('upper',202),rim('lower 1',207),rim('lower 2',207.5)]);
    expect(r.rims).toHaveLength(3);
    expect(r.pairs).toHaveLength(2);
    expect(r.reason).toMatch(/multiple/i);
  });
  it('does not pair flat, narrow, dashed, mixed-layer or clipped strokes',()=>{
    const a=rim('front',202);
    expect(use([]).pairs).toHaveLength(0);
    expect(use([a,rim('leader',207,.3),rim('neck',207,12,13),
      {...rim('dash',207),dashArray:[4,2]},{...rim('other',207),layerName:'notes'}]).pairs).toHaveLength(0);
    expect(use([a,rim('back',207)],{...box,x:286,width:214}).pairs).toHaveLength(0);
  });
  it('rejects a folded or inconsistent trace and duplicated paint from one source',()=>{
    const a=rim('front',202), folded=rim('folded',207);
    folded.subpaths[0].operations.push({type:'curve',p1:q(312,201),p2:q(300,199),p3:q(287,202)});
    expect(use([a,folded]).pairs).toHaveLength(0);
    const b=rim(a.id,207);
    expect(use([{...a,subpaths:[...a.subpaths,...b.subpaths]}]).pairs).toHaveLength(0);
  });
});
