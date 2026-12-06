import {describe,expect,it} from 'vitest';
import {lineCubicHits,lineEllipseHits,circleCircleHits,cubicEllipseHits,ellipseEllipseHits,unitPolynomialRoots,cubicCubicHits,isolatedIntersections,cubicCoincidentInterval} from './curveIntersections';
import {splitCubicBezier} from '../cad-geometry/arcFitting';
import {draftNativePath,materializeNativePath} from './nativePaths';
import {resizeLineToBoundary} from './pathOperations';
import {NativePathScene} from './pathScene';
import {snapPathPoint} from './pathSnap';
import {parseAnalyticEllipse,TAU} from './analyticEllipse';

const p=(x:number,y:number)=>({x,y});
const line=(a:ReturnType<typeof p>,b:ReturnType<typeof p>)=>draftNativePath('line',[a,b]);
const ellipse=(rx:number,ry:number,x=0,y=0)=>parseAnalyticEllipse({center:p(x,y),rx,ry,rotation:0,start:0,sweep:TAU});
describe('native curve intersections',()=>{
  it('isolates crossing and tangent polynomial roots',()=>{
    expect(unitPolynomialRoots([.25,-1,1])[0]).toBeCloseTo(.5,12);
    const roots=unitPolynomialRoots([-.08,.66,-1.5,1]);
    expect(roots).toHaveLength(3);
    for(const [i,t] of [.2,.5,.8].entries())expect(roots[i]).toBeCloseTo(t,10);
    expect(unitPolynomialRoots([0,0,0])).toEqual([]);
  });
  it('intersects a cubic without flattening, including a tangent',()=>{
    const c={p0:p(0,0),p1:p(0,4),p2:p(4,4),p3:p(4,0)};
    const tangent=lineCubicHits({a:p(-1,3),b:p(5,3)},c);
    expect(tangent).toHaveLength(1);expect(tangent[0].point.x).toBeCloseTo(2,10);
    expect(tangent[0].point.y).toBeCloseTo(3,10);
    expect(lineCubicHits({a:p(-1,2),b:p(5,2)},c)).toHaveLength(2);
    expect(lineCubicHits({a:p(-1,4),b:p(5,4)},c)).toEqual([]);
  });
  it('finds two transverse cubic intersections on the original curves',()=>{
    const a={p0:p(0,0),p1:p(1,3),p2:p(2,3),p3:p(3,0)};
    const b={p0:p(0,2),p1:p(1,1),p2:p(2,1),p3:p(3,2)};
    const hits=isolatedIntersections({kind:'cubic',cubic:a},{kind:'cubic',cubic:b});
    expect(hits).toHaveLength(2);
    const r=(1-Math.sqrt(1-2/3))/2;
    expect(hits[0].x).toBeCloseTo(3*r,8);
    expect(hits[1].x).toBeCloseTo(3*(1-r),8);
    for(const h of hits)expect(h.y).toBeCloseTo(1.5,8);
  });
  it('isolates a tangent double root for cubics sharing a monotone parameter coordinate',()=>{
    const a={p0:p(0,3),p1:p(1,-1),p2:p(2,-1),p3:p(3,3)};
    const b={p0:p(0,0),p1:p(1,0),p2:p(2,0),p3:p(3,0)};
    const hits=cubicCubicHits(a,b);
    expect(hits).toHaveLength(1);
    expect(hits[0].x).toBeCloseTo(1.5,9);expect(hits[0].y).toBeCloseTo(0,9);
    expect(cubicCubicHits(a,{...b,p0:p(0,-.01),p1:p(1,-.01),p2:p(2,-.01),p3:p(3,-.01)})).toEqual([]);
  });
  it('distinguishes coincident split spans from isolated crossing points',()=>{
    const a={p0:p(0,0),p1:p(1,3),p2:p(2,3),p3:p(3,0)};
    const [left,right]=splitCubicBezier(a,.5);
    expect(cubicCoincidentInterval(a,left)).toEqual({a:[0,.5],b:[0,1]});
    expect(cubicCoincidentInterval(right,a)).toEqual({a:[0,1],b:[.5,1]});
    expect(cubicCubicHits(a,left)).toEqual([]);
  });
  it('handles translated tiny curves and excludes coincident or separated curves',()=>{
    const a={p0:p(0,0),p1:p(1,3),p2:p(2,3),p3:p(3,0)};
    const b={p0:p(0,2),p1:p(1,1),p2:p(2,1),p3:p(3,2)};
    const map=(c:typeof a,dx:number,dy:number,k:number)=>{
      const f=(q:ReturnType<typeof p>)=>p(dx+q.x*k,dy+q.y*k);
      return {p0:f(c.p0),p1:f(c.p1),p2:f(c.p2),p3:f(c.p3)};
    };
    expect(cubicCubicHits(a,a)).toEqual([]);
    expect(cubicCubicHits(a,map(b,0,10,1))).toEqual([]);
    expect(cubicCubicHits(map(a,20,-3,1e-4),map(b,20,-3,1e-4))).toHaveLength(2);
  });
  it('intersects finite rotated ellipses and respects arc direction',()=>{
    const e={...ellipse(4,2),rotation:Math.PI/2};
    const hits=lineEllipseHits({a:p(-5,0),b:p(5,0)},e);
    expect(hits).toHaveLength(2);
    expect(hits[0].point.x).toBeCloseTo(-2,10);expect(hits[1].point.x).toBeCloseTo(2,10);
    expect(lineEllipseHits({a:p(-5,0),b:p(-3,0)},e)).toEqual([]);
    const arc={...ellipse(4,4),sweep:Math.PI/2};
    const one=lineEllipseHits({a:p(-5,2),b:p(5,2)},arc);
    expect(one).toHaveLength(1);expect(one[0].point.x).toBeCloseTo(Math.sqrt(12),10);
  });
  it('solves circle/circle and general ellipse/ellipse intersections',()=>{
    const a=ellipse(5,5),b=ellipse(5,5,6);
    expect(circleCircleHits(a,b)).toEqual(expect.arrayContaining([p(3,4),p(3,-4)]));
    expect(circleCircleHits(a,ellipse(5,5,10))).toHaveLength(1);
    expect(circleCircleHits(a,a)).toEqual([]);
    const q=ellipseEllipseHits(ellipse(4,2),ellipse(2,4));
    expect(q).toHaveLength(4);
    for(const v of q){expect(Math.abs(v.x)).toBeCloseTo(Math.sqrt(3.2),8);expect(Math.abs(v.y)).toBeCloseTo(Math.sqrt(3.2),8);}
    expect(ellipseEllipseHits(ellipse(4,2),ellipse(4,2))).toEqual([]);
  });
  it('solves cubic/ellipse using the implicit equation',()=>{
    const c={p0:p(-6,0),p1:p(-2,0),p2:p(2,0),p3:p(6,0)};
    const hits=cubicEllipseHits(c,ellipse(4,2));
    expect(hits).toHaveLength(2);
    expect(hits[0].x).toBeCloseTo(-4,9);expect(hits[1].x).toBeCloseTo(4,9);
  });
  it('snaps to curve intersections in translated geometry',()=>{
    const a=materializeNativePath('a',line(p(-10,2),p(10,2)));
    const b=materializeNativePath('b',draftNativePath('circle',[p(0,0),p(5,0)]));
    const scene=new NativePathScene([a,b]),edits=new Map([['b',{x:1,y:0,hidden:false}]]);
    const x=1+Math.sqrt(21),target=p(x+.03,2.02);
    const entities=scene.query({x:x-.5,y:1.5,width:1,height:1},edits);
    const snap=snapPathPoint(target,.2,entities);
    expect(snap?.kind).toBe('intersection');expect(snap?.point.x).toBeCloseTo(x,9);
    expect(snapPathPoint(target,.2,entities,e=>e.shape.id!=='b')).toBeUndefined();
  });
});
describe('boundary trim and extend',()=>{
  it('chooses the nearest interior crossing from the selected end',()=>{
    const target=line(p(-10,0),p(10,0)),boundary=draftNativePath('circle',[p(0,0),p(4,0)]);
    const left=resizeLineToBoundary(target,boundary,'start','trim');
    const right=resizeLineToBoundary(target,boundary,'end','trim');
    expect(left.subpaths[0].points[0].x).toBeCloseTo(-4,10);
    expect(right.subpaths[0].points[1].x).toBeCloseTo(4,10);
    expect(target.subpaths[0].points).toEqual([p(-10,0),p(10,0)]);
  });
  it('extends only in the requested direction and never extends the boundary',()=>{
    const target=line(p(0,0),p(2,0)),boundary=line(p(5,-2),p(5,2));
    expect(resizeLineToBoundary(target,boundary,'end','extend').subpaths[0].points).toEqual([p(0,0),p(5,0)]);
    expect(()=>resizeLineToBoundary(target,boundary,'start','extend')).toThrow();
    expect(()=>resizeLineToBoundary(target,line(p(5,1),p(5,2)),'end','extend')).toThrow();
    expect(()=>resizeLineToBoundary(target,boundary,'end','trim')).toThrow();
  });
});
