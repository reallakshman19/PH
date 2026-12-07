import {describe,it,expect} from 'vitest';
import {referencedAssetKeys} from './workflowAssetCleanup';
describe('workflow asset ownership',()=>{
  it('retains references in nested disabled steps and unfinished recipes',()=>{
    const key='sha256:'+'a'.repeat(64);const ref='workflow-asset:'+key+':input.pdf:abcd';
    const saved=JSON.stringify([{recipe:{draft:true,steps:[{op:'conditional',enabled:false,then:[{op:'merge_files',donorFileIds:[ref]}]}]}}]);
    expect([...referencedAssetKeys(saved)]).toEqual([key]);
  });
});
