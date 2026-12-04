import {describe,it,expect} from 'vitest';
import {selectMatching} from './matching';
import {clipCurve} from './geometry';
import {reconcile} from './representation';
import {dominantDirections,interpretSpatial} from './spatial';
import type {AcquiredRegion,Route,RegionResult} from './contracts';
import {profileForRegion} from './contracts';
const point=(x:number,y:number)=>({x,y});
function line(id:string,x:number,y:number,x2:number,y2:number):Route{return {id,kind:'centerline',sourceIds:[id],curve:{kind:'line',line:{a:point(x,y),b:point(x2,y2)}}};}
function region(routes:Route[]):RegionResult{
  const acquired:AcquiredRegion={input:{documentId:'doc',revision:'1',region:{id:'a',pageNumber:1,name:'A',view:'plan',scale:'scaled',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths:[],raster:[],ocr:[],text:[],notes:[]};
  return {acquired,routes,profile:profileForRegion(acquired.input.region),remainingPathIds:[],notes:[]};
}
describe('V3 geometry and spatial engines',()=>{
  it('optimizes conflicting boundary matches rather than greedy pairing',()=>{
    expect(selectMatching([{left:'a',right:'b',weight:9},{left:'a',right:'c',weight:6},{left:'b',right:'d',weight:6}]).map(e=>e.weight)).toEqual([6,6]);
  });
  it('removes only overlapping intervals of secondary linework',()=>{
    const r=reconcile([line('a',20,0,80,0)],[line('b',0,0,100,0)],.01);
    expect(r).toHaveLength(3);
    expect(r.slice(1).map(x=>x.curve)).toEqual([line('x',0,0,20,0).curve,line('y',80,0,100,0).curve]);
  });
  it('clips an analytic circle into a half circle without flattening',()=>{
    const r=clipCurve({kind:'ellipse',ellipse:{center:point(0,0),rx:10,ry:10,rotation:0,start:0,sweep:Math.PI*2}},{x:0,y:-11,width:11,height:22});
    expect(r.reduce((s,x)=>s+(x.kind==='ellipse'?x.ellipse.sweep:0),0)).toBeCloseTo(Math.PI);
  });
  it('maps scaled plan and elevation separately without inventing missing depth',()=>{
    const r=region([line('a',0,0,10,20)]);
    expect(interpretSpatial(r,{mmPerPt:10}).routes[0].end).toEqual({x:100,y:-200});
    expect(interpretSpatial({...r,profile:{...r.profile,view:'elevation'}},{mmPerPt:10}).routes[0].end).toEqual({x:100,z:-200});
  });
  it('does not scale NTS and preserves written ISO length and signed axis delta',()=>{
    const r=region([line('a',0,0,10,10)]);
    const iso={...r,profile:{...r.profile,view:'isometric' as const,scale:'nts' as const}};
    const options={isoAxes:{x:point(1,1),y:point(-1,1),z:point(0,-1)},routeLengthsMm:{a:3000},mmPerPt:10};
    expect(interpretSpatial(iso,options).routes[0]).toMatchObject({start:{},end:{},axisCandidate:'x',deltaMm:{x:3000,y:0,z:0}});
    expect(interpretSpatial({...r,profile:{...r.profile,scale:'nts'}},{mmPerPt:10}).routes[0].lengthMm).toBeUndefined();
  });
  it('finds unlabeled dominant directions',()=>{
    expect(dominantDirections([line('a',0,0,100,0),line('b',0,0,0,50)]).map(x=>x.angleRad)).toEqual([0,Math.PI/2]);
  });
});
