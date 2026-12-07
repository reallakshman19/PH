// @vitest-environment node
import {describe,it,expect} from 'vitest';
import {WorkflowDependencyExecution} from './dependencyExecution';
import {executeDependencyJob} from './dependencyProtocol';
describe('workflow dependency execution',()=>{
  it('uses the production transform in non-worker recovery and does not alter the input',async()=>{
    const source={fingerprint:'source',engineering:{objects:[],calibrations:{1:{scaleRatio:2,unit:'mm' as const,precision:2},2:{scaleRatio:3,unit:'mm' as const,precision:2}}}};
    const execution=new WorkflowDependencyExecution();
    try{
      const mapping:[[number,number]]=[[1,0]];
      const result=await execution.remap(source,mapping);
      expect(result).toEqual(executeDependencyJob({kind:'remap',project:source,mapping}));
      expect(result?.engineering?.calibrations[1].scaleRatio).toBe(3);
      expect(source.engineering.calibrations[1].scaleRatio).toBe(2);
      expect(await execution.remap(source,[],undefined,true)).toBe(source);
    }finally{execution.dispose();}
  });
  it('does not start cancelled or disposed jobs',async()=>{
    const execution=new WorkflowDependencyExecution(),controller=new AbortController();
    controller.abort();
    await expect(execution.remap({fingerprint:'doc'},[],controller.signal)).rejects.toThrow();
    execution.dispose();
    await expect(execution.remap({fingerprint:'doc'},[])).rejects.toThrow();
  });
});
