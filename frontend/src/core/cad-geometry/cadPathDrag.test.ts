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

describe('precision CAD moves', () => {
  const start = { x: 100, y: 100 }, offset = { x: 12.2532, y: -8.125 };
  it('snaps the displacement, leaving the locked offset untouched at different zooms', () => {
    for (const scale of [1, 2, 3.25]) {
      expect(cadDragTarget(start, { x: 100 + 27 * scale, y: 100 - 17 * scale }, scale, offset, {
        axis: 'x', snapStep: 10,
      })).toEqual({ x: offset.x + 30, y: offset.y });
    }
  });
  it('rounds both signs symmetrically on an exact half step and handles fractional step sizes', () => {
    expect(cadDragTarget(start, { x: 115, y: 85 }, 1, offset, { axis: 'free', snapStep: 10 }))
      .toEqual({ x: offset.x + 20, y: offset.y - 20 });
    expect(cadDragTarget(start, { x: 112, y: 85 }, 10, offset, { axis: 'y', snapStep: 0.25 }))
      .toEqual({ x: offset.x, y: offset.y - 1.5 });
  });
  it('does not create a move for off-axis motion, sub-step motion or overshoot', () => {
    const precision = { axis: 'x', snapStep: 10 } as const;
    expect(cadDragTarget(start, { x: 100, y: 160 }, 1, offset, precision)).toBeNull();
    expect(cadDragTarget(start, { x: 104, y: 160 }, 1, offset, precision)).toBeNull();
    expect(cadDragTarget(start, { x: 106, y: 120 }, 1, { x: 14395, y: 0 }, precision)).toBeNull();
  });
});
