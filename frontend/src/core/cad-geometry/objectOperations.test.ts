import {describe,it,expect} from 'vitest';
import {prepareIndependentObjectChanges,summarizeObjectWarnings} from './objectOperations';
import {composePathTransform,transformNativePath} from '../engineering-canvas/pathTransforms';
import {draftNativePath,materializeNativePath} from '../engineering-canvas/nativePaths';
describe('independent object operations',()=>{
  it('retains successful geometry changes around an unsupported object',()=>{
    const a=materializeNativePath('a',draftNativePath('line',[{x:0,y:0},{x:10,y:0}]));
    const b=materializeNativePath('b',draftNativePath('line',[{x:0,y:0},{x:0,y:10}]));
    const result=prepareIndependentObjectChanges([a,b],p=>p.id,p=>{
      const m=composePathTransform(undefined,{x:0,y:0},{type:'scale',factor:p.id==='a'?2:NaN});
      return transformNativePath(p,m);
    });
    expect(result.changes.map(x=>x.id)).toEqual(['a']);
    expect(result.changes[0].subpaths[0].points[1].x).toBe(20);
    expect(a.subpaths[0].points[1].x).toBe(10);
    expect(b.subpaths[0].points[1].y).toBe(10);
    expect(summarizeObjectWarnings(result.warnings)).toContain('b:');
  });
});
