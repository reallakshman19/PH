// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DocumentWorkflowQueue } from './documentWorkflowQueue';
import { reconcileWorkflowNavigation } from './workflowNavigation';

describe('document-local workflow queue', () => {
  it('allows other documents to run without waiting for a busy source',async()=>{
    const queue=new DocumentWorkflowQueue();
    const order:string[]=[];
    let release!:()=>void;
    const first=queue.run('A',async()=>{order.push('A1');await new Promise<void>(resolve=>{release=resolve;});});
    const second=queue.run('A',async()=>{order.push('A2');});
    await queue.run('B',async()=>{order.push('B1');});
    expect(order).toEqual(['A1','B1']);
    release();
    await Promise.all([first,second]);
    expect(order).toEqual(['A1','B1','A2']);
  });
  it('does not poison the next operation on failure',async()=>{
    const queue=new DocumentWorkflowQueue();
    const failed=queue.run('A',async()=>{throw Error('failed');});
    const next=queue.run('A',async()=>42);
    await expect(failed).rejects.toThrow('failed');
    await expect(next).resolves.toBe(42);
  });
});
describe('concurrent navigation mapping',()=>{
  it('keeps original occurrences through reorder, duplication and deletion',()=>{
    const lineage=[
      {sourceIndex:2,instanceId:'source-2'},
      {sourceIndex:0,instanceId:'new-1',copiedFromInstanceId:'source-0'},
      {sourceIndex:0,instanceId:'source-0'},
    ];
    expect(reconcileWorkflowNavigation(lineage,[1,2,3],3)).toEqual({selectedPages:[1,3],currentPage:1});
    expect(reconcileWorkflowNavigation(lineage,[2],2)).toEqual({selectedPages:[],currentPage:1});
  });
  it('does not select unrelated donor pages when original pages are absent',()=>{
    expect(reconcileWorkflowNavigation([{sourceIndex:null,instanceId:'new-1'}],[1,2],2)).toEqual({selectedPages:[],currentPage:1});
  });
});
