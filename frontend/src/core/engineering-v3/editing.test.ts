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
  it('copies routes independently and preserves original geometry',()=>{
    const s=createEditSession(result([line('a',0,0,20,0)]),{spatial:{routeLengthsMm:{a:3000}}});
    const next=dispatchEngineering(s,{type:'copy',routeIds:['a'],delta:p(0,10)});
    const routes=editableRoutes(next.present);
    expect(routes).toHaveLength(2);
    expect(routes[0].curve).toEqual(line('a',0,0,20,0).curve);
    expect(routes[1].curve).toEqual(line('b',0,10,20,10).curve);
    expect(routes[1].sourceIds).toEqual([]);
    expect(undoEngineering(next).present).toBe(s.present);
  });
  it('scales and mirrors graphical routes without scaling written physical lengths',()=>{
    const s=createEditSession(result([line('a',0,0,10,5)]),{spatial:{routeLengthsMm:{a:1500}}});
    const scaled=dispatchEngineering(s,{type:'transform',routeIds:['a'],factor:2,connected:false});
    expect(pointAt(editableRoutes(scaled.present)[0].curve,1)).toEqual(p(20,10));
    const mirrored=dispatchEngineering(scaled,{type:'transform',routeIds:['a'],mirror:'x',connected:false});
    expect(pointAt(editableRoutes(mirrored.present)[0].curve,1)).toEqual(p(20,-10));
    expect(editedModel(mirrored.present).spatial.routes[0].lengthMm).toBe(1500);
  });
  it('reuses native fillet and creates one undoable engineering transaction',()=>{
    const s=createEditSession(result([line('a',0,0,20,0),line('b',20,0,20,20)]));
    const next=dispatchEngineering(s,{type:'construct',routeIds:['a','b'],operation:{kind:'fillet',distancePt:5}});
    const routes=editableRoutes(next.present);
    expect(routes).toHaveLength(3);
    expect(routes[2].curve.kind).toBe('ellipse');
    expect(undoEngineering(next).present).toBe(s.present);
  });
  it('offsets a straight route without deleting it',()=>{
    const s=createEditSession(result([line('a',0,0,20,0)]));
    const next=dispatchEngineering(s,{type:'construct',routeIds:['a'],operation:{kind:'offset',distancePt:4}});
    expect(editableRoutes(next.present)).toHaveLength(2);
    expect(Math.abs(pointAt(editableRoutes(next.present)[1].curve,0).y)).toBeCloseTo(4);
  });
  it('keeps manual routes and attributes after reprocessing',()=>{
    const s=createEditSession(result([]));
    const added=dispatchEngineering(s,{type:'add',route:line('manual',10,10,20,20),attributes:{boreMm:150}});
    const changed=dispatchEngineering(added,{type:'reprocess',profile:{...s.present.base.profile,representation:'pipe-od'}});
    expect(editableRoutes(changed.present)).toHaveLength(1);
    expect(editedModel(changed.present).components[0].attributes.boreMm).toBe(150);
  });
});
