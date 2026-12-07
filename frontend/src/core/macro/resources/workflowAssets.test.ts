import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { executeMacroRecipe } from '../executor';
import { createWorkflowStepResourceResolver, persistWorkflowAsset, resolveWorkflowResources, workflowResourceIds, workflowResourceLabel, type WorkflowAsset, type WorkflowAssetRepository } from './workflowAssets';
import type { MacroRecipe } from '../types';

function memoryRepo(): WorkflowAssetRepository {
  const rows = new Map<string, WorkflowAsset>();
  return { async put(asset) { rows.set(asset.id, asset); }, async get(id) { return rows.get(id); } };
}
describe('shared workflow asset resolution', () => {
  it('loads only active step resources and retains shared bytes within configured limits',async()=>{
    const repo=memoryRepo();const bytes=new Uint8Array([4,5,6]);
    const a=await persistWorkflowAsset({name:'active.pdf',kind:'pdf',bytes},repo);
    const b=await persistWorkflowAsset({name:'duplicate.pdf',kind:'pdf',bytes},repo);
    const huge=await persistWorkflowAsset({name:'large.pdf',kind:'pdf',bytes:new Uint8Array(8)},repo);
    const resolve=createWorkflowStepResourceResolver({}, {maxDonorFiles:2,maxDonorBytes:3},undefined,repo);
    const branch=await resolve({op:'conditional',condition:{type:'page_count_gt',value:0},then:[{op:'merge_files',donorFileIds:[huge]}]});
    expect(branch.warnings).toEqual([]);expect(Object.keys(branch.files)).toEqual([]);
    const loaded=await resolve({op:'merge_files',donorFileIds:[huge,a,b]});
    expect(loaded.files[a]).toBe(loaded.files[b]);expect(loaded.files[huge]).toBeUndefined();expect(loaded.warnings).toHaveLength(1);
  });
  it('uses content-addressed assets through nested operations without embedding bytes', async () => {
    const repo = memoryRepo();
    const bytes = new Uint8Array([1, 2, 3]);
    const ref = await persistWorkflowAsset({ name: 'Cover.pdf', kind: 'pdf', bytes }, repo);
    const recipe: MacroRecipe = { id: 'a', name: 'a', steps: [{ op: 'conditional', condition: { type: 'page_count_gt', value: 0 }, then: [{ op: 'merge_files', donorFileIds: [ref] }] }] };
    expect(workflowResourceLabel(ref)).toBe('Cover.pdf');
    expect(workflowResourceIds(recipe)).toEqual([ref]);
    const resolved = await resolveWorkflowResources(recipe, {}, repo);
    expect(resolved.files[ref]).toEqual(bytes);
    expect(resolved.warnings).toEqual([]);
    const override = new Uint8Array([9]);
    expect((await resolveWorkflowResources(recipe, { [ref]: override }, repo)).files[ref]).toEqual(override);
    expect((await resolveWorkflowResources(recipe, {}, memoryRepo())).warnings).toHaveLength(1);
  });
  it('shares one verified byte array across duplicate content references',async()=>{
    const repo=memoryRepo();const bytes=new Uint8Array([5,6,7]);
    const first=await persistWorkflowAsset({name:'first.pdf',kind:'pdf',bytes},repo),second=await persistWorkflowAsset({name:'second.pdf',kind:'pdf',bytes},repo);
    const resolved=await resolveWorkflowResources({id:'dedup',name:'Dedup',steps:[{op:'merge_files',donorFileIds:[first,second]}]}, {},repo);
    expect(resolved.files[first]).toBe(resolved.files[second]);expect(resolved.warnings).toEqual([]);
  });
  it('preserves usable execution when a saved resource is unavailable', async () => {
    const repo = memoryRepo();
    const ref = await persistWorkflowAsset({ name: 'Missing.pdf', kind: 'pdf', bytes: new Uint8Array([1]) }, repo);
    const doc = await PDFDocument.create(); doc.addPage();
    const result = await executeMacroRecipe({ id: 'a', name: 'a', steps: [
      { op: 'merge_files', donorFileIds: [ref] },
      { op: 'select_pages', selector: { mode: 'all' } },
    ] }, { workingBytes: await doc.save(), fileName: 'base.pdf', pageCount: 1, selectedPages: [] });
    expect(result.success).toBe(true);
    expect(result.stepResults[0].status).toBe('warning');
    expect(result.selectedPages).toEqual([1]);
  });
});
