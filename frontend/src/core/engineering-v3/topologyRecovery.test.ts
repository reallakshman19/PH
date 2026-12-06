import {describe,it,expect} from 'vitest';
import {NearbyPointIndex} from '../cad-geometry/pointIndex';
import {buildPlanarGraph} from '../cad-geometry/planarGraph';
import {buildRouteGraph} from './routeGraph';
import {reconstructTopology} from './topology';
import {SpatialEnvelopeGrid} from './geometry';
import type {Route} from './contracts';
const p=(x:number,y:number)=>({x,y});
const route=(id:string,a:ReturnType<typeof p>,b:ReturnType<typeof p>):Route=>({id,kind:'centerline',curve:{kind:'line',line:{a,b}},sourceIds:[id]});
describe('topology recovery',()=>{
  it('uses radial tolerance across cell boundaries and safe extreme-coordinate lookup',()=>{
    const index=new NearbyPointIndex<string>(.1);index.insert(p(.099,0),'near');
    index.insert(p(.19,.09),'diagonal');
    expect(index.near(p(.101,0))).toEqual(['near']);
    index.insert(p(1e20,0),'far');expect(index.near(p(1e20,0))).toEqual(['far']);
    const graph=buildPlanarGraph([{id:'a',start:p(0,0),end:p(1.049,0),length:1.049},{id:'b',start:p(1.051,0),end:p(2,0),length:.949}],.1);
    expect(graph.vertices.size).toBe(3);
  });
  it('retains a stale saved branch as unresolved instead of manufacturing a tee',()=>{
    const header=route('a',p(0,0),p(20,0)),branch=route('b',p(10,10),p(10,0));
    const initial=reconstructTopology([header,branch],{autoJoin:false});
    expect(initial.branchCandidates).toHaveLength(1);
    expect(reconstructTopology([header,branch],{autoJoin:false,branchConnections:initial.branchCandidates}).branches).toHaveLength(1);
    const changed=reconstructTopology([header,route('b',p(10,10),p(10,5))],{autoJoin:false,branchConnections:initial.branchCandidates});
    expect(changed.branches).toEqual([]);expect(changed.unresolvedBranches).toEqual(initial.branchCandidates);
    expect(changed.graph.edges).toHaveLength(2);
  });
  it('preserves valid route graph when one endpoint is unusable',()=>{
    const g=buildRouteGraph([route('valid',p(0,0),p(20,0)),route('bad',p(NaN,0),p(1,0))]);
    expect(g.edges.map(e=>e.routeId)).toEqual(['valid']);expect(g.unresolvedRouteIds).toEqual(['bad']);
  });
  it('uses an exact envelope fallback for huge extents rather than enumerating unbounded cells',()=>{
    const grid=new SpatialEnvelopeGrid<string>(1);grid.insert('long',{x:0,y:0,width:1e12,height:0});
    grid.insert('short',{x:2,y:2,width:1,height:1});
    expect(grid.query({x:1e9,y:0,width:1,height:1})).toEqual(['long']);
    expect(grid.query({x:0,y:0,width:1e12,height:10})).toEqual(['long','short']);
  });
});
