import { describe, expect, it } from 'vitest';
import { visibleTextSelectionPolygon, selectionPolygonContains, type SelectionPolygon, type NativeSelectionClip } from '../nativeSelectionGeometry';
const rect: SelectionPolygon = [[0,0],[10,0],[10,4],[0,4]];
const clip = (box: number[], transform = [1,0,0,1,0,0]): NativeSelectionClip => ({ box, transform });
describe('native selection known BBox geometry', () => {
  it('excludes fully clipped text without selecting a false owner', () => {
    expect(visibleTextSelectionPolygon(rect,[clip([0,10,10,12])])).toEqual([]);
  });
  it('excludes clipped half, preserving the visible half', () => {
    const visible = visibleTextSelectionPolygon(rect,[clip([5,0,10,4])]);
    expect(selectionPolygonContains(visible,2,2)).toBe(false);
    expect(selectionPolygonContains(visible,7,2)).toBe(true);
  });
  it('uses rotated rectangle geometry rather than AABB', () => {
    const visible = visibleTextSelectionPolygon(rect,[clip([0,0,4,4],[1,1,-1,1,5,-2])]);
    expect(selectionPolygonContains(visible,2,0)).toBe(false);
    expect(selectionPolygonContains(visible,5,2)).toBe(true);
  });
  it('composes nested clipping scopes', () => {
    const visible = visibleTextSelectionPolygon(rect,[clip([2,0,8,4]),clip([5,0,10,2])]);
    expect(selectionPolygonContains(visible,4,1)).toBe(false);
    expect(selectionPolygonContains(visible,7,1)).toBe(true);
    expect(selectionPolygonContains(visible,7,3)).toBe(false);
  });
  it('retains original envelope for unknown clips and handles reflection', () => {
    expect(visibleTextSelectionPolygon(rect,[clip([0,0,4,4],[NaN])])).toEqual(rect);
    const visible = visibleTextSelectionPolygon(rect,[clip([0,0,5,4],[-1,0,0,1,10,0])]);
    expect(selectionPolygonContains(visible,7,2)).toBe(true);
    expect(selectionPolygonContains(visible,2,2)).toBe(false);
  });
});
