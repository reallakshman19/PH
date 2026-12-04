import {describe,it,expect} from 'vitest';
import type {AcquiredRegion,RegionResult,Route} from './contracts';
import {profileForRegion} from './contracts';
import {createEditSession,dispatchEngineering,editableRoutes,editedModel,undoEngineering,redoEngineering} from './editing';
import {buildRouteGraph} from './routeGraph';
import {reconstructTopology} from './topology';
import {pointAt} from './geometry';
const p=(x:number,y:number)=>({x,y});
const line=(id:string,x:number,y:number,x2:number,y2:number):Route=>({id,kind:'centerline',sourceIds:[id],curve:{kind:'line',line:{a:p(x,y),b:p(x2,y2)}}});
function result(routes:Route[]):RegionResult{
  const acquired:AcquiredRegion={input:{documentId:'doc',revision:'1',region:{id:'r',name:'r',pageNumber:1,view:'plan',scale:'nts',lines:'centerline',rect:{x:0,y:0,width:100,height:100}}},paths:[],text:[],ocr:[],raster:[],notes:[]};
  return {acquired,routes,profile:profileForRegion(acquired.input.region),remainingPathIds:[],notes:[]};
}
describe('V3 parametric engineering transactions',()=>{
  it('moves every incident endpoint and undoes in one transaction',()=>{
    const initial=createEditSession(result([line('a',0,0,10,0),line('b',10,0,10,20)]));
    const node=buildRouteGraph(initial.present.base.routes).nodes.find(n=>n.ports.length===2)!;
    const moved=dispatchEngineering(initial,{type:'move-node',nodeId:node.id,point:p(15,0)});
    const [a,b]=editableRoutes(moved.present);expect(pointAt(a.curve,1)).toEqual(p(15,0));expect(pointAt(b.curve,0)).toEqual(p(15,0));
    expect(undoEngineering(moved).present).toBe(initial.present);
    expect(redoEngineering(undoEngineering(moved)).present).toBe(moved.present);
  });
  it('splits header and creates a real three-port junction',()=>{
    const s=createEditSession(result([line('h',0,10,20,10),line('b',10,0,10,10)]));
    const candidate=reconstructTopology(s.present.base.routes).branchCandidates[0];
    const changed=dispatchEngineering(s,{type:'connect-branch',candidate});
    const routes=editableRoutes(changed.present);
    expect(routes).toHaveLength(3);
    expect(buildRouteGraph(routes).nodes.some(n=>n.ports.length===3)).toBe(true);
  });
  it('does not allocate an NTS physical length by drawing proportions',()=>{
    const s=createEditSession(result([line('a',0,0,20,0)]),{spatial:{routeLengthsMm:{a:3000}}});
    const changed=dispatchEngineering(s,{type:'split',routeId:'a',t:.25});
    expect(editedModel(changed.present).spatial.routes.every(r=>r.lengthMm===undefined)).toBe(true);
    const explicit=dispatchEngineering(s,{type:'split',routeId:'a',t:.25,lengthsMm:[1000,2000]});
    expect(editedModel(explicit.present).spatial.routes.map(r=>r.lengthMm)).toEqual([1000,2000]);
  });
  it('merges adjacent collinear routes and sums explicit lengths',()=>{
    const s=createEditSession(result([line('a',0,0,10,0),line('b',10,0,20,0)]),{spatial:{routeLengthsMm:{a:1000,b:2000}}});
    const changed=dispatchEngineering(s,{type:'merge',routeIds:['a','b']});
    expect(editableRoutes(changed.present)).toHaveLength(1);
    expect(editedModel(changed.present).spatial.routes[0].lengthMm).toBe(3000);
  });
  it('keeps manual routes and attributes after reprocessing',()=>{
    const s=createEditSession(result([]));
    const added=dispatchEngineering(s,{type:'add',route:line('manual',10,10,20,20),attributes:{boreMm:150}});
    const changed=dispatchEngineering(added,{type:'reprocess',profile:{...s.present.base.profile,representation:'pipe-od'}});
    expect(editableRoutes(changed.present)).toHaveLength(1);
    expect(editedModel(changed.present).components[0].attributes.boreMm).toBe(150);
  });
});
