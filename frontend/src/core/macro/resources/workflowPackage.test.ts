import {describe,it,expect} from 'vitest';
import {PDFDocument} from 'pdf-lib';
import {describeWorkflowInputs} from './resourceInputs';
import {exportWorkflowPackage,importWorkflowPackage} from './workflowPackage';
import type {MacroRecipe} from '../types';
describe('portable workflow resources',()=>{
  const recipe:MacroRecipe={id:'bundle',name:'Bundle',steps:[{op:'merge_files',donorFileIds:['cover','missing']},{op:'conditional',condition:{type:'page_count_gt',value:0},then:[{op:'insert_pdf',donorFileId:'cover',atIndex:0}]}]};
  it('deduplicates nested references in the runtime collector',()=>{
    expect(describeWorkflowInputs(recipe)).toMatchObject([{id:'cover',kind:'pdf',uses:2},{id:'missing',kind:'pdf',uses:1}]);
  });
  it('round trips actual PDF bytes and reports missing resources without losing the recipe',async()=>{
    const doc=await PDFDocument.create();doc.addPage();
    const bytes=await doc.save();
    const exported=await exportWorkflowPackage(recipe,{cover:bytes});
    expect(exported.warnings.join(' ')).toContain('missing');
    const imported=await importWorkflowPackage(exported.bytes);
    expect(imported.recipe).toEqual(recipe);
    expect(imported.files.cover.bytes).toEqual(bytes);
    expect(imported.files.cover.pageCount).toBe(1);
    expect(imported.warnings.join(' ')).toContain('missing');
  });
});
