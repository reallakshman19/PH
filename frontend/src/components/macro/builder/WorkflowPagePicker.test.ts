import { describe, expect, it } from 'vitest';
import { toggleWorkflowPage } from './WorkflowPagePicker';
describe('workflow thumbnail selection',()=>{
  it('retains user order and removes only the clicked page',()=>{
    expect(toggleWorkflowPage([3,1],5)).toEqual([3,1,5]);
    expect(toggleWorkflowPage([3,1,5],1)).toEqual([3,5]);
  });
  it('supports shift ranges and single page targets',()=>{
    expect(toggleWorkflowPage([5],2,5,true)).toEqual([5,4,3,2]);
    expect(toggleWorkflowPage([2,3],1,3,true,true)).toEqual([1]);
  });
});
