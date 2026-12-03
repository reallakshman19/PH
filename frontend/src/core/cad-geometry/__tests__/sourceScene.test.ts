import { describe, expect, it } from 'vitest';
import { buildSourceScene, type SourceSceneInput } from '../sourceScene';

const ops = { constructPath: 91, stroke: 20, clip: 29, paintImageXObject: 85, beginMarkedContentProps: 79, endMarkedContent: 80 };
function input(paths: number[][]): SourceSceneInput {
  return { pageNumber: 9, width: 100, height: 100, viewportTransform: [1, 0, 0, -1, 0, 100],
    operatorList: { ops, fnArray: paths.map(() => 91), argsArray: paths.map(points => [20, [new Float32Array(points)]]) } };
}
describe('source CAD preview scene', () => {
  it('does not truncate or stitch coincident source paths, even above 2500', () => {
    const scene = buildSourceScene(input(Array.from({ length: 3001 }, () => [0, 1, 1, 1, 2, 1])));
    expect(scene.paths).toHaveLength(3001);
    expect(new Set(scene.paths.map(p => p.id)).size).toBe(3001);
    expect(scene.paths[3000].subpaths[0].operations).toEqual([
      { type: 'move', point: { x: 1, y: 99 } }, { type: 'line', point: { x: 2, y: 99 } },
    ]);
  });
  it('preserves a curve, stable object identity and layer across a crop and counts reference-only content', () => {
    const source = input([[0, 10, 90, 2, 15, 80, 25, 95, 30, 90], [0, 80, 20, 1, 95, 25]]);
    const list = source.operatorList;
    source.operatorList = { ...list, fnArray: [79, 91, 80, 91, 29, 85],
      argsArray: [['OC', { type: 'OCG', id: 'linework' }], list.argsArray[0], [], list.argsArray[1], [], []] };
    const full = buildSourceScene(source);
    const cropped = buildSourceScene({ ...source, region: { x: -3, y: 0, width: 40, height: 24 } });
    expect(cropped.region).toEqual({ x: 0, y: 0, width: 37, height: 24 });
    expect(cropped.paths).toEqual([full.paths[0]]);
    expect(cropped.paths[0].subpaths[0].operations[1].type).toBe('curve');
    expect(cropped.layers).toEqual(['linework']);
    expect(cropped).toMatchObject({ outside: 1, imageOps: 1, clipOps: 1 });
  });
  it('rejects empty and outside regions rather than showing the full sheet', () => {
    expect(() => buildSourceScene({ ...input([]), region: { x: 101, y: 5, width: 3, height: 5 } })).toThrow('outside');
  });
});
