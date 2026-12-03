import { act,renderHook } from '@testing-library/react';
import { describe,expect,it } from 'vitest';
import { describeOcrPages,useOcrPageScope,type OcrPageScope } from '../workflow/OcrPageScopeControl';

describe('OCR target preference',()=>{
  it('retains an explicit choice across navigation defaults and reopening, but not a new document',()=>{
    const first=renderHook(({id,initial}:{id:string;initial:OcrPageScope})=>useOcrPageScope(id,initial),
      {initialProps:{id:'scope-pdf-a',initial:'all'}});
    act(()=>first.result.current[1]('current'));
    first.rerender({id:'scope-pdf-a',initial:'selected'});
    expect(first.result.current[0]).toBe('current');
    first.unmount();
    const reopened=renderHook(({id,initial}:{id:string;initial:OcrPageScope})=>useOcrPageScope(id,initial),
      {initialProps:{id:'scope-pdf-a',initial:'selected'}});
    expect(reopened.result.current[0]).toBe('current');
    reopened.rerender({id:'scope-pdf-b',initial:'all'});
    expect(reopened.result.current[0]).toBe('all');
  });

  it('shows physical page numbers, merges consecutive indexes, and keeps gaps explicit',()=>{
    expect(describeOcrPages([2])).toBe('page 3');
    expect(describeOcrPages([6,0,2,3,4,2])).toBe('pages 1, 3–5, 7');
    expect(describeOcrPages([])).toBe('no pages');
  });
});
