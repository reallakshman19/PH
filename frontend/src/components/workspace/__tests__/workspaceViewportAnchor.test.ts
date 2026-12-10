import { describe,expect,it } from 'vitest';
import type { PageNode } from '@/core/pages/types';
import { retainedViewportOffsets,clampViewportOffset } from '../workspaceViewportAnchor';
const page:PageNode={pageId:'p6',documentKey:'r1',originalPageNumber:6,currentIndex:5,width:612,height:792,rotation:0};
const prior={generation:3,mode:'continuous',page,zoom:100,offset:-130,horizontalOffset:210};
describe('physical viewport anchors',()=>{
  it('retains signed offset and horizontal pan when an earlier page is removed or reordered',()=>{
    expect(retainedViewportOffsets(prior,{...prior,page:{...page,currentIndex:2,documentKey:'r2'}})).toEqual({offset:-130,horizontalOffset:210});
  });
  it('scales both offsets at a changed zoom',()=>{
    expect(retainedViewportOffsets(prior,{...prior,zoom:125})).toEqual({offset:-162.5,horizontalOffset:262.5});
  });
  it('does not reuse a different physical page, file generation or layout mode',()=>{
    for(const next of [{...prior,page:{...page,pageId:'other'}},{...prior,generation:4},{...prior,mode:'single'}])
      expect(retainedViewportOffsets(prior,next)).toEqual({offset:0,horizontalOffset:0});
  });
  it('does not pretend an old coordinate anchor survives crop or rotation',()=>{
    for(const p of [{...page,width:600},{...page,height:700},{...page,rotation:90 as const}])
      expect(retainedViewportOffsets(prior,{...prior,page:p})).toEqual({offset:0,horizontalOffset:0});
  });
  it('clamps the final target to actual scroll extent without prematurely clipping signed anchors',()=>{
    expect(clampViewportOffset(900+prior.offset,1600,800)).toBe(770);
    expect(clampViewportOffset(-10,1600,800)).toBe(0);
    expect(clampViewportOffset(1000,1600,800)).toBe(800);
    expect(clampViewportOffset(NaN,1600,800)).toBe(0);
  });
});
