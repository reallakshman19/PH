import { describe,expect,it } from 'vitest';
import { draftNativePath,parseNativePathData } from './nativePaths';
import { resizeLineEnd,splitNativePath,worldToPathPoint } from './pathOperations';
import { cubicPoint } from './pathBounds';
import { ellipsePoint } from './analyticEllipse';
import { transformPoint } from '../cad-geometry/matrix';
import type { AffineMatrix2D } from '../cad-geometry/types';

describe('native path operations',()=>{
  it('trims and extends either line end by an exact distance without changing source',()=>{
    const a={x:0,y:0},b={x:6,y:8};
    const data=draftNativePath('line',[a,b]);
    const trim=resizeLineEnd(data,'end',-5);
    expect(trim.subpaths[0].points).toEqual([a,{x:3,y:4}]);
    expect(resizeLineEnd(data,'start',5).subpaths[0].points).toEqual([{x:-3,y:-4},b]);
    expect(data.subpaths[0].points).toEqual([a,b]);
    expect(()=>resizeLineEnd(data,'start',-10)).toThrow();
    expect(()=>resizeLineEnd(draftNativePath('circle',[a,b]),'end',5)).toThrow();
  });
  it('splits a cubic into exact subcurves sharing the same point',()=>{
    const p0={x:0,y:0},p1={x:0,y:20},p2={x:30,y:20},p3={x:30,y:0};
    const data=parseNativePathData({paintingOp:'stroke',strokeWidth:2,
      subpaths:[{operations:[{type:'move',point:p0},{type:'curve',p1,p2,p3}]}]});
    const t=.37,[left,right]=splitNativePath(data,t);
    const midpoint=cubicPoint(p0,p1,p2,p3,t);
    const evalPath=(path:typeof data,u:number)=>{
      const [a,b,c,d]=path.subpaths[0].points;
      return cubicPoint(a,b,c,d,u);
    };
    const shared=evalPath(left,1);
    expect(shared.x).toBeCloseTo(midpoint.x,12);expect(shared.y).toBeCloseTo(midpoint.y,12);
    expect(evalPath(right,0)).toEqual(shared);
    for(const u of [0,.2,.7,1]){
      const l=evalPath(left,u),r=evalPath(right,u);
      const expectedL=cubicPoint(p0,p1,p2,p3,t*u),expectedR=cubicPoint(p0,p1,p2,p3,t+(1-t)*u);
      expect(l.x).toBeCloseTo(expectedL.x,12);expect(l.y).toBeCloseTo(expectedL.y,12);
      expect(r.x).toBeCloseTo(expectedR.x,12);expect(r.y).toBeCloseTo(expectedR.y,12);
    }
    expect(()=>splitNativePath(data,0)).toThrow();
    expect(()=>splitNativePath({...data,dashArray:[2,1]},.5)).toThrow();
  });
  it('splits an analytic ellipse without flattening it',()=>{
    const data=draftNativePath('ellipse',[{x:10,y:20},{x:30,y:25}]);
    const [left,right]=splitNativePath(data,.25);
    expect(left.analytic!.sweep).toBeCloseTo(Math.PI/2);
    expect(right.analytic!.sweep).toBeCloseTo(3*Math.PI/2);
    expect(ellipsePoint(left.analytic!,left.analytic!.start+left.analytic!.sweep))
      .toEqual(ellipsePoint(right.analytic!,right.analytic!.start));
    expect(left.subpaths[0].isClosed).toBe(false);
    expect(right.subpaths[0].isClosed).toBe(false);
  });
  it('maps a dragged page point back through translation, scale, rotation and reflection',()=>{
    const p={x:3,y:7};
    const matrices:AffineMatrix2D[]=[[0,2,-2,0,100,50],[-3,0,0,3,12,20],[1e-8,0,0,1e-8,0,0]];
    for(const m of matrices){
      const world=transformPoint(p,m),recovered=worldToPathPoint({x:world.x+5,y:world.y-8},5,-8,m);
      expect(recovered.x).toBeCloseTo(p.x,6);expect(recovered.y).toBeCloseTo(p.y,6);
    }
  });
});
