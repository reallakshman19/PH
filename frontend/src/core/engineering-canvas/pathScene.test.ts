import { describe, expect, it } from 'vitest';
import type { SourceScenePath, SceneRect } from '../cad-geometry/sourceScene';
import { sceneIntersects } from '../cad-geometry/sourceScene';
import { cubicPoint, pathGeometryBounds, pathPaintBounds } from './pathBounds';
import { NativePathScene, type PathPlacement } from './pathScene';

function line(id: string, x: number, y: number, layerName?: string): SourceScenePath {
  const a = { x,y }, b = { x:x+2,y };
  return {
    id, paintingOp:'stroke', strokeWidth:1, layerName,
    subpaths:[{ points:[a,b], isClosed:false,
      operations:[{type:'move',point:a},{type:'line',point:b}] }],
    bounds:{x:x-2,y:y-2,width:6,height:4},
  };
}

describe('native path geometry', () => {
  it('uses cubic extrema, not control polygon corners or flattened chords', () => {
    const p0={x:20,y:120},p1={x:80,y:40},p2={x:140,y:40},p3={x:200,y:120};
    const path:SourceScenePath = {
      id:'curve',paintingOp:'stroke',strokeWidth:2,
      bounds:{x:20,y:40,width:180,height:80},
      subpaths:[{points:[p0,p1,p2,p3],isClosed:false,operations:[
        {type:'move',point:p0},{type:'curve',p1,p2,p3},
      ]}],
    };
    // PR #184's legacy four-chord fixture, in viewport coordinates.
    expect(cubicPoint(p0,p1,p2,p3,0.5)).toEqual({x:110,y:60});
    expect(pathGeometryBounds(path)).toEqual({x:20,y:60,width:180,height:60});
    const bounds=pathPaintBounds(path)!;
    expect(bounds.x).toBeCloseTo(19);
    expect(bounds.y).toBeCloseTo(59);
    expect(bounds.width).toBeCloseTo(182);
    expect(bounds.height).toBeCloseTo(62);
    const scene=new NativePathScene([path]);
    expect(scene.query({x:100,y:41,width:20,height:10},new Map())).toEqual([]);
    expect(scene.query({x:100,y:58,width:20,height:6},new Map()).map(e=>e.shape.id)).toEqual(['curve']);
  });
  it('includes square caps and miter join envelopes', () => {
    const path=line('square',0,0);
    path.lineCap='square';
    expect(pathPaintBounds(path)!.x).toBeLessThanOrEqual(-Math.SQRT2/2);
    path.subpaths[0].operations.push({type:'line',point:{x:1,y:1}});
    path.miterLimit=10;
    expect(pathPaintBounds(path)!.x).toBeLessThanOrEqual(-5);
  });
});

describe('native path scene', () => {
  it('retains source order, duplicate geometry and moved/hidden state across queries', () => {
    const scene=new NativePathScene([line('a',0,0,'A'),line('b',0,0,'B'),
      line('c',100,100,'A'),line('d',0,0,'A')]);
    const edits=new Map<string,PathPlacement>([
      ['a',{x:100,y:100,hidden:false}],
      ['c',{x:-100,y:-100,hidden:false}],
      ['d',{x:0,y:0,hidden:true}],
      ['unrelated-page',{x:0,y:0,hidden:false}],
    ]);
    const rect={x:-3,y:-3,width:10,height:10};
    expect(scene.query(rect,edits).map(e=>e.shape.id)).toEqual(['b','c']);
    expect(scene.query(rect,edits,'A').map(e=>e.shape.id)).toEqual(['c']);
    expect(scene.query({x:97,y:97,width:10,height:10},edits).map(e=>e.shape.id)).toEqual(['a']);
    expect(scene.get('c',edits)).toMatchObject({dx:-100,dy:-100});
    expect(scene.get('d',edits)).toBeUndefined();
    expect(scene.query(rect,new Map()).map(e=>e.shape.id)).toEqual(['a','b','d']);
  });
  it('matches a brute-force search on a 5,000-path drawing without losing edge contacts', () => {
    const paths=Array.from({length:5000},(_,i)=>line(String(i),(i%100)*10,Math.floor(i/100)*10));
    const scene=new NativePathScene(paths);
    const edits=new Map<string,PathPlacement>([
      ['0',{x:510,y:110,hidden:false}],['1151',{x:0,y:0,hidden:true}],
      ['4999',{x:-980,y:-480,hidden:false}],
    ]);
    const rects:SceneRect[]=[
      {x:508,y:108,width:50,height:50},
      {x:0,y:0,width:5,height:5},
      {x:4,y:2,width:0,height:0},
      {x:-20,y:-20,width:1100,height:600},
    ];
    for(const rect of rects) {
      const expected=paths.filter(p=>{
        const e=edits.get(p.id);
        return !e?.hidden&&sceneIntersects(rect,{...p.bounds,x:p.bounds.x+(e?.x??0),y:p.bounds.y+(e?.y??0)});
      }).map(p=>p.id);
      expect(scene.query(rect,edits).map(e=>e.shape.id)).toEqual(expected);
    }
  });
});
