import { describe, expect, it } from 'vitest';
import { planResizeAtOriginalScale } from './pageResizeGeometry';

describe('resize paper at original scale', () => {
  const visible = { x: -12, y: 40, width: 250, height: 450 };

  it.each([0, 90, 180, 270])('centers the same drawing without scaling at rotation %d', rotation => {
    const actual = planResizeAtOriginalScale({
      pageIndex: 2, visible, rotation, userUnit: 2,
      target: { width: 800, height: 600 }, orientation: 'preset', alignment: 'center',
    });
    const sideways = rotation % 180 !== 0;
    expect(actual.previous).toEqual(visible);
    expect(actual.next).toEqual(sideways
      ? { x: -37, y: 65, width: 300, height: 400 }
      : { x: -87, y: 115, width: 400, height: 300 });
    expect(actual.shift).toEqual(sideways ? { x: -50, y: 50 } : { x: 150, y: -150 });
    expect(actual.clipsVisibleArea).toBe(true);
    expect(actual.exposesOutsidePreviousBoundary).toBe(true);
  });

  it('preserves the visible top-left corner and portrait orientation when requested', () => {
    const result = planResizeAtOriginalScale({
      pageIndex: 0, visible, rotation: 0, userUnit: 1,
      target: { width: 420, height: 300 }, orientation: 'preserve', alignment: 'top-left',
    });
    expect(result.displayWidth).toBe(300);
    expect(result.displayHeight).toBe(420);
    expect(result.next).toEqual({ x: -12, y: 70, width: 300, height: 420 });
    expect(result.shift).toEqual({ x: 0, y: 0 });
  });
});
