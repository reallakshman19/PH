import { describe, expect, it } from 'vitest';
import { cadPathSha256, parseCadProject, type CadProjectV1 } from '../cadProjectCodec';
import { buildSourceScene } from '../sourceScene';

const source = 'sha256:' + 'a'.repeat(64);
const edit = { pageNumber: 1, pathId: 'cad-op-path-1-1', pathSha256: 'sha256:' + 'b'.repeat(64), x: 4, y: 0, hidden: false };
const payload: CadProjectV1 = { version: 1, sourcePdfSha256: source, edits: [edit] };

describe('CAD project codec', () => {
  it('normalizes sparse edits and rejects the wrong PDF digest', () => {
    expect(parseCadProject(payload, source)).toEqual(payload);
    expect(() => parseCadProject(payload, 'sha256:' + 'c'.repeat(64))).toThrow('different source PDF');
  });
  it.each([
    [edit, edit],
    [{ ...edit, pathId: 'cad-op-path-2-1' }],
    [{ ...edit, x: Infinity }],
    [{ ...edit, x: 0 }],
    [{ ...edit, pathSha256: '' }],
  ])('rejects malformed or duplicate edits: %j', (...edits) => {
    expect(() => parseCadProject({ ...payload, edits }, source)).toThrow('Invalid or unsupported');
  });
  it('round-trips native transforms in v2 and leaves v1 unchanged',()=>{
    const transform=[0,1,-1,0,20,0];
    const v2={version:2,sourcePdfSha256:source,edits:[{...edit,x:0,transform}]};
    expect(parseCadProject(v2,source)).toEqual(v2);
    expect(parseCadProject(payload,source)).toEqual(payload);
    expect(()=>parseCadProject({...v2,version:1},source)).toThrow();
    for(const invalid of [[1,0,0,2,0,0],[1,0,1,1,0,0],[0,0,0,0,0,0],[Infinity,0,0,1,0,0]]){
      expect(()=>parseCadProject({...v2,edits:[{...edit,transform:invalid}]},source)).toThrow();
    }
  });
  it('does not truncate large edit sets at the old 2048 ceiling',()=>{
    const edits=Array.from({length:3000},(_,i)=>({...edit,pathId:`cad-op-path-1-${i+1}`}));
    expect(parseCadProject({...payload,edits},source).edits).toHaveLength(3000);
  });
  it('checks hash continuity separately from matched path ordinals', async () => {
    const path = (end: number) => buildSourceScene({
      pageNumber: 1, width: 100, height: 100, viewportTransform: [1, 0, 0, 1, 0, 0],
      operatorList: { ops: { constructPath: 91, stroke: 20 }, fnArray: [91], argsArray: [[20, [new Float32Array([0, 10, 10, 1, end, 10])]]] },
    }).paths[0];
    expect(path(30).id).toBe(path(31).id);
    expect(await cadPathSha256(path(30))).toBe(await cadPathSha256(path(30)));
    expect(await cadPathSha256(path(30))).not.toBe(await cadPathSha256(path(31)));
  });
});
