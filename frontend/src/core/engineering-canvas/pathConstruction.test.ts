import {describe,expect,it} from 'vitest';
import {draftNativePath} from './nativePaths';
import {joinNativePolylines,offsetNativePath,chamferNativeLines,filletNativeLines} from './pathConstruction';
import {ellipsePoint} from './analyticEllipse';

const p=(x:number,y:number)=>({x,y});
const line=(a:ReturnType<typeof p>,b:ReturnType<typeof p>)=>draftNativePath('line',[a,b]);
const a=line(p(10,0),p(0,0)),b=line(p(0,0),p(0,10));
describe('native path construction',()=>{
  it('joins reversed endpoint orientation without adding a bridge',()=>{
    const joined=joinNativePolylines(a,line(p(0,10),p(0,0)));
    expect(joined.subpaths[0].points).toEqual([p(10,0),p(0,0),p(0,10)]);
    expect(a.subpaths[0].points).toEqual([p(10,0),p(0,0)]);
    expect(()=>joinNativePolylines(a,line(p(0,1),p(0,10)))).toThrow();
    expect(()=>joinNativePolylines(a,{...b,strokeWidth:2})).toThrow();
  });
  it('offsets open and closed polylines by signed normal distance',()=>{
    expect(offsetNativePath(line(p(0,0),p(10,0)),2).subpaths[0].points).toEqual([p(0,2),p(10,2)]);
    const path=draftNativePath('polyline',[p(0,0),p(10,0),p(10,10)]);
    expect(offsetNativePath(path,2).subpaths[0].points).toEqual([p(0,2),p(8,2),p(8,10)]);
    const rect=draftNativePath('rectangle',[p(0,0),p(10,10)]);
    const inset=offsetNativePath(rect,2);
    expect(inset.subpaths[0].points).toEqual([p(2,2),p(8,2),p(8,8),p(2,8)]);
    expect(inset.subpaths[0].isClosed).toBe(true);
    expect(()=>offsetNativePath(rect,6)).toThrow();
    expect(()=>offsetNativePath(path,12)).toThrow();
  });
  it('preserves exact radius in circular offsets and rejects noncircular offset',()=>{
    const circle=draftNativePath('circle',[p(0,0),p(10,0)]);
    const inner=offsetNativePath(circle,2),outer=offsetNativePath(circle,-2);
    expect(inner.analytic?.rx).toBe(8);
    expect(outer.analytic?.ry).toBe(12);
    expect(inner.analytic?.center).toEqual(p(0,0));
    expect(()=>offsetNativePath(circle,10)).toThrow();
    expect(()=>offsetNativePath(draftNativePath('ellipse',[p(0,0),p(10,5)]),2)).toThrow();
  });
  it('chamfers a corner with equal setback and preserves outer ends',()=>{
    const [first,second,edge]=chamferNativeLines(a,b,2);
    expect(first.subpaths[0].points).toEqual([p(10,0),p(2,0)]);
    expect(second.subpaths[0].points).toEqual([p(0,2),p(0,10)]);
    expect(edge.subpaths[0].points).toEqual([p(2,0),p(0,2)]);
    expect(()=>chamferNativeLines(a,b,10)).toThrow();
  });
  it('constructs exact tangent fillets in both orientations',()=>{
    for(const [first,second] of [[a,b],[b,a]]){
      const [left,right,arc]=filletNativeLines(first,second,2);
      const e=arc.analytic!;
      expect(e.rx).toBe(2);
      expect(e.center.x).toBeCloseTo(2,12);expect(e.center.y).toBeCloseTo(2,12);
      const start=ellipsePoint(e,e.start),end=ellipsePoint(e,e.start+e.sweep);
      const tangentA=left.subpaths[0].points[1],tangentB=right.subpaths[0].points[0];
      expect(start.x).toBeCloseTo(tangentA.x,12);expect(start.y).toBeCloseTo(tangentA.y,12);
      expect(end.x).toBeCloseTo(tangentB.x,12);expect(end.y).toBeCloseTo(tangentB.y,12);
      const v=left.subpaths[0].points[0];
      expect((v.x-start.x)*(start.x-e.center.x)+(v.y-start.y)*(start.y-e.center.y)).toBeCloseTo(0,12);
      expect(Math.abs(e.sweep)).toBeCloseTo(Math.PI/2,12);
    }
    expect(()=>filletNativeLines(a,b,11)).toThrow();
    expect(()=>filletNativeLines(a,line(p(0,0),p(-10,0)),1)).toThrow();
  });
});
