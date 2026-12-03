import {describe,expect,it} from 'vitest';
import {arcPoint, checkElbowTangents, fitElbowOutline, pairElbowOutlines} from './elbowReview';
import type {SelectedOutline} from './straightCenterline';
import type {Point2D} from '@/core/cad-geometry/types';

const box={x:0,y:0,width:500,height:400};
const circle=(id:string,radius:number,center={x:250,y:200})=>fitElbowOutline(Array.from({length:21},(_,i)=>arcPoint({center,radius},-Math.PI/2+i*Math.PI/40)),id,'facets','a');
const edge=(id:string,a:Point2D,b:Point2D):SelectedOutline=>({span:[a,b],pieceIds:[id],bandCount:1});
const tangents=(gap=0)=>[
  edge('IA',{x:100,y:160},{x:250-gap,y:160}), edge('IB',{x:290,y:200+gap},{x:290,y:340}),
  edge('OA',{x:100,y:135},{x:250-gap,y:135}), edge('OB',{x:315,y:200+gap},{x:315,y:340}),
];
describe('paired elbow review',()=>{
  it('finds a supported quarter-circle with four uniquely matched native edges',()=>{
    const pair=pairElbowOutlines(circle('i',40),circle('o',65),box);
    expect(pair.center.x).toBeCloseTo(250,5);
    expect(pair.center.y).toBeCloseTo(200,5);
    expect(pair.radius).toBeCloseTo(52.5,5);
    expect((pair.end-pair.start)*180/Math.PI).toBeCloseTo(90,5);
    const r=checkElbowTangents(pair,tangents().reverse());
    expect(r.verified).toBe(true);
    expect(r.maxGap).toBeLessThan(.001);
  });
  it('does not fire a candidate across a flange or before seeing all four tangent edges',()=>{
    const pair=pairElbowOutlines(circle('i',40),circle('o',65),box);
    const r=checkElbowTangents(pair,tangents(20));
    expect(r.verified).toBe(false);
    expect(r.maxGap).toBeCloseTo(20,5);
    expect(r.maxAngle).toBeLessThan(.001);
    expect(()=>checkElbowTangents(pair,tangents().slice(0,3))).toThrow('four distinct');
  });
  it('rejects a displaced curve, a duplicate curve, and an inward straight',()=>{
    expect(()=>pairElbowOutlines(circle('i',40),circle('o',65,{x:255,y:200}),box)).toThrow('same bend');
    expect(()=>pairElbowOutlines(circle('i',40),circle('i',40),box)).toThrow('distinct');
    const pair=pairElbowOutlines(circle('i',40),circle('o',65),box);
    const wrong=tangents();
    wrong[0]=edge('inward',{x:250,y:160},{x:280,y:160});
    expect(checkElbowTangents(pair,wrong).verified).toBe(false);
  });
  it('rejects sparse and straight evidence',()=>{
    expect(()=>fitElbowOutline([{x:1,y:1},{x:2,y:1}], 'a','facets')).toThrow('Not enough');
    expect(()=>fitElbowOutline(Array.from({length:10},(_,i)=>({x:i,y:1})), 'a','facets')).toThrow('poorly constrained');
  });
});
