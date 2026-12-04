import { describe,expect,it } from 'vitest';
import { draftNativePath,materializeNativePath,parseNativePathData,copyNativeGeometry,nativeControlPoints,modifyNativeControlPoint } from './nativePaths';
import { snapPathPoint, segmentIntersection, perpendicularFoot } from './pathSnap';
import { NativePathScene,type PathPlacement } from './pathScene';
import { pathGeometryBounds } from './pathBounds';
import { parseCadProject } from '../cad-geometry/cadProjectCodec';

const id='cad-local-path-1-'+'a'.repeat(32);
describe('native CAD entities',()=>{
  it('creates line, polyline, rectangle and cubic circle/ellipse with independent identity',()=>{
    const a={x:10,y:20},b={x:30,y:40};
    for(const kind of ['line','polyline','rectangle','circle','ellipse'] as const){
      const data=draftNativePath(kind,[a,b],'CAD');
      expect(parseNativePathData(JSON.parse(JSON.stringify(data)))).toEqual(data);
      const shape=materializeNativePath(id,data);
      expect(shape.id).toBe(id);
      expect(shape.layerName).toBe('CAD');
      expect(shape.subpaths[0].operations.some(op=>op.type==='curve')).toBe(kind==='circle'||kind==='ellipse');
      expect(copyNativeGeometry(shape)).toEqual(data);
    }
    expect(pathGeometryBounds(draftNativePath('rectangle',[a,b]))).toEqual({x:10,y:20,width:20,height:20});
    expect(pathGeometryBounds(draftNativePath('ellipse',[a,b]))).toEqual({x:-10,y:0,width:40,height:40});
    expect(()=>draftNativePath('line',[a,a])).toThrow();
  });
  it('changes a native vertex or cubic control without mutating the original',()=>{
    const data=draftNativePath('ellipse',[{x:0,y:0},{x:20,y:10}]);
    const handle=nativeControlPoints(data).find(p=>p.slot==='p1')!;
    const changed=modifyNativeControlPoint(data,handle,{x:21,y:8});
    const before=data.subpaths[0].operations[1],after=changed.subpaths[0].operations[1];
    expect(before.type).toBe('curve');
    expect(after).toMatchObject({type:'curve',p1:{x:21,y:8}});
    expect(nativeControlPoints(data).find(p=>p.slot==='p1')?.point).toEqual(handle.point);
    expect(changed.subpaths[0].operations[2]).toEqual(data.subpaths[0].operations[2]);
    expect(()=>materializeNativePath(id,changed)).not.toThrow();
  });
  it('round trips independent native entities through v3 and rejects source impersonation',()=>{
    const source='sha256:'+'b'.repeat(64);
    const native=draftNativePath('line',[{x:1,y:2},{x:3,y:4}],'CAD');
    const edit={pageNumber:1,pathId:id,pathSha256:'sha256:'+'c'.repeat(64),x:0,y:0,hidden:false,native,nativeOrder:3};
    const payload={version:3,sourcePdfSha256:source,edits:[edit]};
    expect(parseCadProject(JSON.parse(JSON.stringify(payload)),source)).toEqual(payload);
    expect(()=>parseCadProject({...payload,version:2},source)).toThrow();
    expect(()=>parseCadProject({...payload,edits:[{...edit,pathId:'cad-op-path-1-1'}]},source)).toThrow();
    expect(()=>parseCadProject({...payload,edits:[{...edit,nativeOrder:-1}]},source)).toThrow();
  });
  it('snaps to moved native geometry, respects hidden entities and rejects clipped candidates',()=>{
    const data=draftNativePath('line',[{x:0,y:0},{x:10,y:0}]);
    const scene=new NativePathScene([materializeNativePath(id,data)]);
    const placement=new Map<string,PathPlacement>([[id,{x:20,y:10,hidden:false}]]);
    const query={x:15,y:5,width:25,height:10};
    const entities=scene.query(query,placement);
    expect(snapPathPoint({x:25.1,y:10},1,entities)).toMatchObject({kind:'midpoint',point:{x:25,y:10}});
    expect(snapPathPoint({x:30,y:10.5},1,entities)).toMatchObject({kind:'endpoint',point:{x:30,y:10}});
    expect(snapPathPoint({x:30,y:10},1,entities,()=>false)).toBeUndefined();
    placement.set(id,{x:20,y:10,hidden:true});
    expect(snapPathPoint({x:30,y:10},1,scene.query(query,placement))).toBeUndefined();
  });
});

describe('advanced line snapping',()=>{
  it('snaps to finite intersections and perpendicular feet without extending segments',()=>{
    const a={x:0,y:0},b={x:20,y:0},c={x:7,y:-10},d={x:7,y:20};
    expect(segmentIntersection(a,b,c,d)).toEqual({x:7,y:0});
    expect(segmentIntersection(a,b,{x:21,y:-10},{x:21,y:20})).toBeUndefined();
    expect(segmentIntersection(a,b,{x:1,y:0},{x:19,y:0})).toBeUndefined();
    expect(perpendicularFoot(a,b,{x:6,y:10})).toEqual({x:6,y:0});
    expect(perpendicularFoot(a,b,{x:-1,y:10})).toBeUndefined();
    const scene=new NativePathScene([
      materializeNativePath('a',draftNativePath('line',[a,b])),
      materializeNativePath('b',draftNativePath('line',[c,d])),
    ]);
    const entities=scene.query({x:5,y:-2,width:5,height:4},new Map());
    expect(snapPathPoint({x:7.1,y:.1},.5,entities)).toMatchObject({kind:'intersection',point:{x:7,y:0}});
    expect(snapPathPoint({x:7.1,y:.1},.5,entities,e=>e.shape.id==='a')).toBeUndefined();
    expect(snapPathPoint({x:6.1,y:.1},.5,entities,undefined,{x:6,y:10})).toMatchObject({kind:'perpendicular',point:{x:6,y:0}});
  });
});
