import {describe,expect,it} from 'vitest';
import {resolveOwnedWriterDocumentKey} from './writerDocumentOwnership';
describe('Writer document ownership for formatting and editing',()=>{
  it.each([
    [null,'writer-a',true,'writer-a'],
    ['pdf-a','pdf-a',false,'pdf-a'],
    ['pdf-b','pdf-a',false,null],
    ['pdf-a','writer-a',true,null],
    [null,'pdf-a',false,null],
    [null,null,true,null],
    ['pdf-a',null,false,null],
    ['', 'writer-b',true,'writer-b'],
  ] as const)('resolves only the current document (%s, %s, blank=%s)',(session,writer,blank,expected)=>{
    expect(resolveOwnedWriterDocumentKey(session,writer,blank)).toBe(expected);
  });
});
