import { describe, expect, it } from 'vitest';
import type { SourceScenePath, SceneRect } from '../cad-geometry/sourceScene';
import { sceneIntersects } from '../cad-geometry/sourceScene';
import { cubicPoint, pathGeometryBounds, pathPaintBounds } from './pathBounds';
import { NativePathScene, type PathPlacement } from './pathScene';
import { composePathTransform, transformNativePath } from './pathTransforms';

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
  it('keeps live query and selection coherent across moves, hides, transforms, and undo', () => {
    const scene = new NativePathScene([line('a',0,0)]);
    const transform: NonNullable<PathPlacement['transform']> = [1,0,0,1,40,0];
    const edits = new Map([['a',{x:20,y:0,hidden:false,transform}]]);
    const rect = (x: number) => ({x,y:0,width:0,height:0});
    const original = scene.preparePlacements(edits);
    const expectLive = (x: number) => {
      const placed = scene.get('a',edits);
      expect(placed).toBeDefined();
      expect(scene.query(rect(x),edits)).toEqual([placed]);
    };

    expectLive(60);
    edits.get('a')!.hidden = true;
    expect(scene.get('a',edits)).toBeUndefined();
    expect(scene.query(rect(60),edits)).toEqual([]);
    expect(original.query(rect(60))).toEqual([original.get('a')]);
    edits.get('a')!.hidden = false;
    edits.get('a')!.x = 40;
    transform[4] = 60;
    expectLive(100);
    expect(scene.query(rect(60),edits)).toEqual([]);
    expect(original.query(rect(100))).toEqual([]);
    edits.delete('a');
    expectLive(0);
    expect(scene.query(rect(100),edits)).toEqual([]);
    expect(original.query(rect(60))).toEqual([original.get('a')]);
  });
  it('retains valid spatial queries when an unrelated path has non-finite geometry',()=>{
    const bad=line('bad',NaN,0),good=line('good',10,10);
    const scene=new NativePathScene([bad,good]);
    expect(scene.get('bad',new Map())?.shape).toBe(bad);
    expect(scene.query({x:8,y:8,width:6,height:4},new Map()).map(e=>e.shape.id)).toEqual(['good']);
  });
  it('refreshes transformed paint and hit bounds when an existing placement is edited',()=>{
    const scene=new NativePathScene([line('a',0,0)]);
    const edit={x:0,y:0,hidden:false,transform:[2,0,0,2,0,0] as NonNullable<PathPlacement['transform']>,appearance:{strokeWidth:1,strokeColor:'#000000'}};
    const edits=new Map([['a',edit]]);
    const first=scene.preparePlacements(edits);
    expect(first.get('a')?.renderShape.strokeWidth).toBe(2);
    edit.appearance.strokeWidth=5;edit.appearance.strokeColor='#ff0000';
    const second=scene.preparePlacements(edits);
    expect(second.get('a')?.renderShape.strokeWidth).toBe(10);
    expect(second.get('a')?.renderShape.strokeColor).toBe('#ff0000');
    expect(first.get('a')?.renderShape.strokeWidth).toBe(2);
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

describe('native path modification commands',()=>{
  it('preserves cubic controls, source identity and page-anchored clips through composition',()=>{
    const p0={x:0,y:0},p1={x:0,y:4},p2={x:4,y:4},p3={x:4,y:0};
    const source:SourceScenePath={
      id:'curve',paintingOp:'stroke',strokeWidth:2,dashArray:[4,2],dashPhase:1,
      bounds:{x:0,y:0,width:4,height:4},
      subpaths:[{points:[p0,p1,p2,p3],isClosed:false,operations:[
        {type:'move',point:p0},{type:'curve',p1,p2,p3},
      ]}],
      clips:[{rule:'nonzero',subpaths:line('clip',0,0).subpaths}],
    };
    const rotate=composePathTransform(undefined,{x:0,y:0},{type:'rotate',degrees:90});
    const scale=composePathTransform(rotate,{x:0,y:0},{type:'scale',factor:2});
    const mirror=composePathTransform(scale,{x:0,y:0},{type:'mirror',axis:'y'});
    const path=transformNativePath(source,mirror);
    const curve=path.subpaths[0].operations[1];
    expect(curve.type).toBe('curve');
    if(curve.type!=='curve')throw Error('lost native curve');
    expect(curve.p1.x).toBeCloseTo(8);expect(curve.p1.y).toBeCloseTo(0);
    expect(curve.p2.x).toBeCloseTo(8);expect(curve.p2.y).toBeCloseTo(8);
    expect(curve.p3.x).toBeCloseTo(0);expect(curve.p3.y).toBeCloseTo(8);
    expect(path.strokeWidth).toBeCloseTo(4);
    expect(path.dashArray).toEqual([8,4]);
    expect(path.dashPhase).toBe(2);
    expect(path.clips).toBe(source.clips);
    expect(source.subpaths[0].operations[1]).toEqual({type:'curve',p1,p2,p3});
    expect(()=>composePathTransform(undefined,p0,{type:'scale',factor:0})).toThrow();
  });
  it('indexes rotated geometry at its new location without changing the source record',()=>{
    const source=line('a',10,0);
    const scene=new NativePathScene([source]);
    const transform=composePathTransform(undefined,{x:0,y:0},{type:'rotate',degrees:90});
    const edits=new Map<string,PathPlacement>([['a',{x:0,y:0,hidden:false,transform}]]);
    expect(scene.query({x:9,y:-1,width:4,height:2},edits)).toEqual([]);
    const result=scene.query({x:-1,y:9,width:2,height:4},edits);
    expect(result).toHaveLength(1);
    expect(result[0].shape).toBe(source);
    expect(result[0].renderShape.subpaths[0].points[0].y).toBeCloseTo(10);
    expect(scene.get('a',edits)?.renderShape).toBe(result[0].renderShape);
  });
});

describe('large drawing viewport reuse',()=>{
  it('queries a 100,000-entity drawing with dense edit records without rescanning the placements on every frame',()=>{
    const paths=Array.from({length:100000},(_,i)=>line(String(i),(i%500)*10,Math.floor(i/500)*10,i%2?'A':'B'));
    const scene=new NativePathScene(paths);
    class CountedMap extends Map<string,PathPlacement>{
      iterations=0;
      override [Symbol.iterator](){this.iterations++;return super[Symbol.iterator]();}
    }
    const edits=new CountedMap(paths.map((p,i)=>[p.id,{x:i%100===0?20:0,y:0,hidden:i%97===0}]));
    const rects=Array.from({length:24},(_,i)=>({x:100+i*10,y:50+i*10,width:70,height:70}));
    const prepared=scene.preparePlacements(edits);
    for(const rect of rects){
      const expected=paths.filter(p=>{
        const e=edits.get(p.id)!;
        return !e.hidden&&sceneIntersects(rect,{...p.bounds,x:p.bounds.x+e.x,y:p.bounds.y+e.y});
      }).map(p=>p.id);
      expect(prepared.query(rect).map(e=>e.shape.id)).toEqual(expected);
    }
    expect(edits.iterations).toBe(1);
    const first=prepared.query(rects[0]),second=prepared.query(rects[0]);
    expect(second[0]).toBe(first[0]);
    const next=new Map(edits);
    next.set('0',{x:120,y:60,hidden:false});
    expect(scene.query(rects[0],next).some(e=>e.shape.id==='0')).toBe(true);
    expect(prepared.query(rects[0]).some(e=>e.shape.id==='0')).toBe(false);
  },20000);
});
