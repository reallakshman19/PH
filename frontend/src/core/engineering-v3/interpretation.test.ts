import {describe,it,expect} from 'vitest';
import {buildRouteGraph,propagateCoordinates} from './routeGraph';
import {parseLengthMm} from './dimensions';
import type {Route} from './contracts';
const line=(id:string,x:number,y:number,x2:number,y2:number):Route=>({id,kind:'centerline',sourceIds:[id],curve:{kind:'line',line:{a:{x,y},b:{x:x2,y:y2}}}});
describe('V3 interpretation primitives',()=>{
  it('parses explicit drawing units without interpreting line tags as lengths',()=>{
    expect(parseLengthMm('1,500 mm')).toBe(1500);
    expect(parseLengthMm('2.5 m')).toBe(2500);
    expect(parseLengthMm('12 in')).toBeCloseTo(304.8);
    expect(parseLengthMm('DN150')).toBeUndefined();
  });
  it('keeps crossing interiors independent',()=>{
    const g=buildRouteGraph([line('a',0,10,20,10),line('b',10,0,10,20)]);
    expect(g.nodes).toHaveLength(4);
  });
  it('propagates signed physical dimensions without guessing unanchored coordinates',()=>{
    const g=buildRouteGraph([line('a',0,0,10,10),line('b',10,10,10,0)]);
    const spatial=[{routeId:'a',start:{},end:{},deltaMm:{x:100,y:0,z:0}},{routeId:'b',start:{},end:{},deltaMm:{x:0,y:0,z:50}}];
    const start=g.edges.find(e=>e.routeId==='a')!.start,end=g.edges.find(e=>e.routeId==='b')!.end;
    expect(propagateCoordinates(g,spatial).coordinates[end]).toEqual({});
    expect(propagateCoordinates(g,spatial,{[start]:{x:0,z:0}}).coordinates[end]).toEqual({x:100,z:50});
  });
});
