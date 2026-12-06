import { describe, expect, it } from 'vitest';
import type { CadPathSubpath, Point2D } from '../cad-geometry/types';
import type { SourceScenePath } from '../cad-geometry/sourceScene';
import type { NativePathEntity } from './pathScene';
import { exportNativeDxf } from './exportNativeDxf';

const point = (x: number,y: number) => ({ x,y });
const linePoints = [point(15,25),point(25,35)];
const stroke = (a: Point2D,b: Point2D): CadPathSubpath => ({
  points:[a,b], isClosed:false, operations:[{type:'move',point:a},{type:'line',point:b}],
});
const region = {x:10,y:20,width:100,height:80};
const shape = (id='p', patch: Partial<SourceScenePath> = {}): SourceScenePath => ({
  id, subpaths:[stroke(linePoints[0],linePoints[1])], paintingOp:'stroke', strokeWidth:1,
  bounds:{x:15,y:25,width:10,height:10}, ...patch,
});
const placed = (path:SourceScenePath, dx=0,dy=0): NativePathEntity => ({
  shape:path, renderShape:path, bounds:path.bounds, dx,dy,order:0,
});
function decode(s:string) {
  const lines=s.trimEnd().split('\r\n');
  const groups = Array.from({length:lines.length/2},(_,i)=>[Number(lines[2*i]),lines[2*i+1]] as const);
  const records: Array<Array<readonly [number,string]>> = [];
  for(const pair of groups) {
    if(pair[0]===0)records.push([]);
    records.at(-1)?.push(pair);
  }
  return {groups,records};
}
const values = (group: Array<readonly [number,string]>,code:number) => group.filter(x=>x[0]===code).map(x=>Number(x[1]));

describe('Native CAD DXF export',()=>{
  it('applies edits, flips sheet Y, keeps unitless coordinates, and deduplicates ids',()=>{
    const bare=shape('p',{layerName:'Piping / A'});
    const moved=shape('p',{layerName:'Piping / A', subpaths:[stroke(point(17,27),point(31,38))]});
    const result=exportNativeDxf([{...placed(bare,4,-2),renderShape:moved},placed(bare)],region);
    const {groups,records}=decode(result.text);
    expect(groups.slice(0,6)).toEqual([[0,'SECTION'],[2,'HEADER'],[9,'$ACADVER'],[1,'AC1015'],[9,'$INSUNITS'],[70,'0']]);
    const l=records.find(r=>r[0][1]==='LINE')!;
    expect(values(l,10)).toEqual([11]);
    expect(values(l,20)).toEqual([75]);
    expect(values(l,11)).toEqual([25]);
    expect(values(l,21)).toEqual([64]);
    expect(l).toContainEqual([8,'Piping___A']);
    expect([result.paths,result.entities]).toEqual([1,1]);
  });
  it('encodes cubic Béziers exactly as degree-three clamped splines and closes filled outlines',()=>{
    const curve=shape('c',{paintingOp:'fill',subpaths:[{points:[],isClosed:false,operations:[
      {type:'move',point:point(15,25)}, {type:'curve',p1:point(20,24),p2:point(22,38),p3:point(25,35)},
    ]}]});
    const {records}=decode(exportNativeDxf([placed(curve)],region).text);
    const s=records.find(r=>r[0][1]==='SPLINE')!;
    expect(values(s,71)).toEqual([3]);
    expect(values(s,40)).toEqual([0,0,0,0,1,1,1,1]);
    expect(values(s,10)).toEqual([5,10,12,15]);
    expect(values(s,20)).toEqual([75,76,62,65]);
    const l=records.find(r=>r[0][1]==='LINE')!;
    expect([values(l,10)[0],values(l,11)[0]]).toEqual([15,5]);
  });
  it('preserves endpoints and midpoint for rotated partial ellipses with either axis order and direction',()=>{
    for(const [rx,ry,sweep] of [[14,5,1.4],[5,14,1.4],[14,5,-1.4],[5,14,-1.4]]) {
      const e={center:point(50,50),rotation:.45,rx,ry,start:2.8,sweep};
      const {records}=decode(exportNativeDxf([placed(shape('e',{analytic:e}))],region).text);
      const arc=records.find(r=>r[0][1]==='ELLIPSE')!;
      const x=values(arc,11)[0], y=values(arc,21)[0], ratio=values(arc,40)[0];
      const s=values(arc,41)[0], end=values(arc,42)[0], turn=(end-s+Math.PI*2)%(Math.PI*2);
      expect(turn).toBeCloseTo(Math.abs(sweep),12);
      for(const t of [0,.5,1]){
        const got=s+turn*t, from=e.start+sweep*(sweep>0?1-t:t);
        const sourceX=40+rx*Math.cos(e.rotation)*Math.cos(from)-ry*Math.sin(e.rotation)*Math.sin(from);
        const sourceY=50-rx*Math.sin(e.rotation)*Math.cos(from)-ry*Math.cos(e.rotation)*Math.sin(from);
        expect(40+x*Math.cos(got)-y*ratio*Math.sin(got)).toBeCloseTo(sourceX,10);
        expect(50+y*Math.cos(got)+x*ratio*Math.sin(got)).toBeCloseTo(sourceY,10);
      }
    }
  });
  it('does not leak geometry outside a clipping mask, and checks the current moved placement',()=>{
    const a=point(3,10), b=point(40,10), c=point(40,45), d=point(3,45);
    const clip={rule:'nonzero' as const,subpaths:[{points:[a,b,c,d],isClosed:true,
      operations:[{type:'move' as const,point:a},...([b,c,d].map(p=>({type:'line' as const,point:p}))),{type:'close' as const}]}]};
    const result=exportNativeDxf([
      placed(shape('inside',{clips:[clip]})), placed(shape('moved',{clips:[clip]}),35,0),
      placed(shape('bad',{subpaths:[stroke(point(15,25),point(Number.NaN,50))]})),
    ],region);
    expect(result.paths).toBe(1);
    expect(result.omitted).toEqual({content:0,clipped:1,invalid:1});
  });
});
