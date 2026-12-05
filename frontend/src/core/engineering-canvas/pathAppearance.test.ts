import { describe, expect, it } from 'vitest';
import { draftNativePath, materializeNativePath } from './nativePaths';
import { captureCadAppearance, planCadPaint, withCadPaint } from './pathAppearance';
import { NativePathScene } from './pathScene';
import { parseCadEdits } from '../cad-geometry/cadProjectCodec';
describe('CAD appearance', () => {
  it('preserves geometry and stroke semantics when copying style across workspaces', () => {
    const shape=materializeNativePath('cad-op-path-1-1',draftNativePath('line',[{x:0,y:0},{x:30,y:20}]));
    const patch=planCadPaint({type:'shape-rect',properties:{borderColor:'#ff0000',borderWidth:4,backgroundColor:'#00ff00',opacity:0}},shape,undefined,2);
    expect(patch).toEqual({strokeColor:'#ff0000',strokeWidth:2,strokeAlpha:0});
    expect(withCadPaint(shape,patch).subpaths).toBe(shape.subpaths);
    expect(captureCadAppearance(withCadPaint(shape,patch))?.properties.opacity).toBe(0);
    const edit={pageNumber:1,pathId:shape.id,pathSha256:'sha256:'+'a'.repeat(64),x:0,y:0,hidden:false,appearance:patch};
    expect(parseCadEdits([edit],3)).toEqual([edit]);
    expect(new NativePathScene([shape]).get(shape.id,new Map([[shape.id,edit]]))?.renderShape.strokeColor).toBe('#ff0000');
  });
});
