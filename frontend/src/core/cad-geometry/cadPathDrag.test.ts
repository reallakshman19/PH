import { describe, expect, it } from 'vitest';
import { cadDragTarget } from './cadPathDrag';

describe('CAD drag coordinates',()=>{
  it('translates pixels at the current zoom, including a pre-existing offset',()=>{
    expect(cadDragTarget({x:100,y:70},{x:145,y:40},1.5,{x:12.5,y:-8.25})).toEqual({x:42.5,y:-28.25});
  });
  it('preserves the exact existing offset on the axis that did not move',()=>{
    expect(cadDragTarget({x:100,y:70},{x:145,y:70},1.5,{x:0,y:-8.2532})).toEqual({x:30,y:-8.2532});
  });
  it('does not commit pointer jitter, non-finite coordinates, or oversized offsets',()=>{
    expect(cadDragTarget({x:1,y:1},{x:3,y:2},1,{x:0,y:0})).toBeNull();
    expect(cadDragTarget({x:1,y:1},{x:12,y:2},0,{x:0,y:0})).toBeNull();
    expect(cadDragTarget({x:1,y:1},{x:NaN,y:2},1,{x:0,y:0})).toBeNull();
    expect(cadDragTarget({x:1,y:1},{x:12,y:2},1,{x:14400,y:0})).toBeNull();
  });
});
