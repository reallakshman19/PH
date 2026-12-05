import {describe,it,expect} from 'vitest';
import type {Route} from './contracts';
import {reconstructTopology} from './topology';
import {recognizeComponents,matchSymbols} from './components';
import {solveCoordinates} from './solver';
const p=(x:number,y:number)=>({x,y});
const line=(id:string,x:number,y:number,x2:number,y2:number):Route=>({id,kind:'centerline',sourceIds:[id],curve:{kind:'line',line:{a:p(x,y),b:p(x2,y2)}}});
describe('V3 engineering model primitives',()=>{
  it('uses sheet mm joins and does not require line or bore attributes',()=>{
    const r=[line('a',0,0,10,0),line('b',15,0,30,0)];
    expect(reconstructTopology(r,{joinSheetMm:6}).joins).toHaveLength(1);
    expect(reconstructTopology(r,{joinSheetMm:1}).joins).toHaveLength(0);
    expect(reconstructTopology(r,{attributes:{a:{lineTag:'A'},b:{lineTag:'B'}}}).joins).toHaveLength(0);
  });
  it('proposes endpoint-to-interior tees, not crossing interiors',()=>{
    const r=[line('a',0,10,20,10),line('b',10,0,10,10),line('c',15,0,15,20)];
    const t=reconstructTopology(r,{autoJoin:false});
    expect(t.branchCandidates).toHaveLength(1);
    expect(t.branches).toHaveLength(0);
    expect(recognizeComponents(r,reconstructTopology(r,{autoJoin:false,branchConnections:t.branchCandidates})).some(c=>c.kind==='tee')).toBe(true);
  });
  it('recognizes a 90-degree connected route bend',()=>{
    const r=[line('a',0,0,10,0),line('b',10,0,10,10)];
    expect(recognizeComponents(r,reconstructTopology(r,{autoJoin:false})).find(c=>c.kind==='elbow')?.angleDeg).toBeCloseTo(90);
  });
  it('matches symbol geometry under rotation and scale',()=>{
    const a={id:'valve',ports:2,kind:'valve' as const,segments:[{a:p(0,0),b:p(1,1)},{a:p(1,0),b:p(0,1)}]};
    const b={id:'b',ports:2,segments:[{a:p(10,20),b:p(8,22)},{a:p(10,22),b:p(8,20)}]};
    expect(matchSymbols(b,[a])[0].error).toBeCloseTo(0);
  });
  it('solves anchored dimensions while leaving unanchored axes unknown',()=>{
    const r=solveCoordinates({nodeIds:['a','b','c'],fixed:{a:{x:100}},deltas:[{id:'ab',from:'a',to:'b',deltaMm:{x:10,y:20}},{id:'bc',from:'b',to:'c',deltaMm:{x:30}}]});
    expect(r.coordinates.c.x).toBeCloseTo(140);expect(r.coordinates.b.y).toBeUndefined();
    expect(r.coordinates.a.x).toBe(100);
  });
  it('returns partial least-squares solutions for conflicting dimensions',()=>{
    const r=solveCoordinates({nodeIds:['a','b'],fixed:{a:{x:0}},deltas:[{id:'1',from:'a',to:'b',deltaMm:{x:10}},{id:'2',from:'a',to:'b',deltaMm:{x:14}}]});
    expect(r.coordinates.b.x).toBeCloseTo(12);expect(r.residuals.map(e=>e.errorMm)).toEqual([2,-2]);
  });
});
