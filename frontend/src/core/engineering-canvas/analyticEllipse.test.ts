import { describe,expect,it } from 'vitest';
import { circleArc,ellipseBounds,ellipsePoint,ellipseTangents,parseAnalyticEllipse,transformEllipse,TAU } from './analyticEllipse';
import { draftNativePath,materializeNativePath,parseNativePathData,modifyNativeControlPoint,nativeControlPoints } from './nativePaths';
import { NativePathScene } from './pathScene';
import { snapPathPoint } from './pathSnap';
import { parseCadProject } from '../cad-geometry/cadProjectCodec';

describe('analytic native CAD curves',()=>{
  it('retains exact ellipse parameters and rotated bounds',()=>{
    const e=parseAnalyticEllipse({center:{x:10,y:20},rx:12,ry:5,rotation:Math.PI/2,start:0,sweep:TAU});
    const b=ellipseBounds(e);
    expect(b.x).toBeCloseTo(5);expect(b.y).toBeCloseTo(8);
    expect(b.width).toBeCloseTo(10);expect(b.height).toBeCloseTo(24);
    expect(ellipsePoint(e,0).y).toBeCloseTo(32);
  });
  it('handles partial arc extents and mirror direction',()=>{
    const e=circleArc({x:0,y:0},{x:10,y:0},{x:0,y:10});
    expect(e.sweep).toBeCloseTo(Math.PI/2);
    expect(ellipseBounds(e)).toMatchObject({width:10,height:10});
    const mirrored=transformEllipse(e,[1,0,0,-1,0,0]);
    expect(mirrored.sweep).toBeCloseTo(-Math.PI/2);
    const end=ellipsePoint(mirrored,mirrored.start+mirrored.sweep);
    expect(end.x).toBeCloseTo(0);expect(end.y).toBeCloseTo(-10);
    expect(()=>circleArc({x:0,y:0},{x:0,y:0},{x:0,y:10})).toThrow();
  });
  it('computes real tangency and rejects interior points',()=>{
    const e=parseAnalyticEllipse({center:{x:0,y:0},rx:10,ry:10,rotation:0,start:0,sweep:TAU});
    const tangents=ellipseTangents(e,{x:20,y:0});
    expect(tangents).toHaveLength(2);
    for(const p of tangents){
      expect(p.x).toBeCloseTo(5);
      expect(Math.hypot(p.x,p.y)).toBeCloseTo(10);
      expect(p.x*(20-p.x)-p.y*p.y).toBeCloseTo(0);
    }
    expect(ellipseTangents(e,{x:1,y:0})).toEqual([]);
  });
  it('persists analytic geometry and snaps to its center, even for partial arcs',()=>{
    const native=draftNativePath('arc',[{x:0,y:0},{x:20,y:0},{x:20,y:20}]);
    const id='cad-local-path-1-'+'a'.repeat(32),digest='sha256:'+'c'.repeat(64);
    const payload={version:3,sourcePdfSha256:digest,edits:[{pageNumber:1,pathId:id,pathSha256:digest,
      x:5,y:5,hidden:false,native,nativeOrder:0}]};
    const reopened=parseCadProject(JSON.parse(JSON.stringify(payload)),digest);
    expect(reopened.edits[0].native?.analytic).toEqual(native.analytic);
    const scene=new NativePathScene([materializeNativePath(id,native)]);
    const edits=new Map([[id,{x:5,y:5,hidden:false}]]);
    const candidates=scene.query({x:4,y:4,width:2,height:2},edits);
    expect(snapPathPoint({x:5.1,y:5},1,candidates)).toMatchObject({kind:'center',point:{x:5,y:5}});
    const data=parseNativePathData(native);
    const handle=nativeControlPoints(data).find(h=>h.slot==='p1')!;
    const free=modifyNativeControlPoint(data,handle,{x:20,y:2});
    expect(free.analytic).toBeUndefined();
    expect(data.analytic).toBeDefined();
  });
});
