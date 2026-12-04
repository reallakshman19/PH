import {describe,it,expect} from 'vitest';
import {solveLengthChains,slopeDelta,physicalElbow,elbowDisplacement} from './physicalConstraints';
import {buildRouteGraph} from './routeGraph';
import type {Route} from './contracts';
const p=(x:number,y:number)=>({x,y});
const line=(id:string,a:ReturnType<typeof p>,b:ReturnType<typeof p>):Route=>({id,kind:'centerline',sourceIds:[id],curve:{kind:'line',line:{a,b}}});
describe('physical constraints from written dimensions and solved geometry',()=>{
 it('subtracts one known span from a written chain total without scaling NTS geometry',()=>{
  const routes=[line('a',p(0,0),p(10,0)),line('b',p(10,0),p(15,0))],g=buildRouteGraph(routes);
  const chains=[{id:'total',routeIds:['a','b'],totalMm:1000}];
  expect(solveLengthChains(routes,g,{a:250},chains).lengths.b).toBe(750);
  expect(solveLengthChains(routes,g,{},chains).lengths).toEqual({});
  expect(solveLengthChains(routes,g,{a:250},chains,{b:undefined}).lengths.b).toBeUndefined();
 });
 it('uses a signed slope with explicit length basis',()=>{
  const r={routeId:'a',start:{},end:{},axisCandidate:'x' as const,directionSign:1 as const};
  expect(slopeDelta(r,1000,{routeId:'a',ratio:.005,direction:-1,lengthBasis:'horizontal'})).toEqual({x:1000,y:0,z:-5});
  const d=slopeDelta(r,1000,{routeId:'a',ratio:.1,direction:1,lengthBasis:'centerline'})!;
  expect(Math.hypot(d.x!,d.z!)).toBeCloseTo(1000);
 });
 it('computes a physical 90 degree radius from XYZ tangent ports, not projected angle',()=>{
  const routes=[line('left',p(-10,0),p(0,0)),{...line('elbow',p(0,0),p(10,10)),curve:{kind:'ellipse' as const,ellipse:{center:p(0,10),rx:10,ry:10,rotation:0,start:-Math.PI/2,sweep:Math.PI/2}}},line('right',p(10,10),p(10,20))];
  const graph=buildRouteGraph(routes),coordinates=Object.fromEntries(graph.nodes.map(n=>[n.id,{x:n.point.x*10,y:n.point.y*10,z:0}]));
  const c={id:'elbow',kind:'elbow' as const,routeIds:['elbow'],nodeIds:[],attributes:{},projectedAngleDeg:61};
  const bend=physicalElbow(c,graph,routes,coordinates);
  expect(bend?.radiusMm).toBeCloseTo(100);expect(bend?.angleRad).toBeCloseTo(Math.PI/2);
  expect(physicalElbow(c,graph,routes,{})).toBeUndefined();
  expect(elbowDisplacement({...c,attributes:{bendRadiusMm:100}},graph,[{routeId:'left',start:{},end:{},deltaMm:{x:20,y:0,z:0}},{routeId:'right',start:{},end:{},deltaMm:{x:0,y:20,z:0}}],routes)).toEqual({x:expect.closeTo(100),y:expect.closeTo(100),z:0});
 });
});
