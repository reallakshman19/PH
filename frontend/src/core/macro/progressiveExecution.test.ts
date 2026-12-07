import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { executeMacroRecipe } from './executor';
import type { MacroExecutionContext, MacroRecipe } from './types';

async function context(): Promise<MacroExecutionContext> {
  const doc = await PDFDocument.create(); doc.addPage([400,600]); doc.addPage([500,700]);
  return { workingBytes: await doc.save(), pageCount: 2, currentPage: 1, selectedPages: [1], fileName: 'base.pdf' };
}
describe('progressive production workflow', () => {
  it('continues independent native work when one donor exceeds its configured limit',async()=>{
    const ctx=await context();
    const result=await executeMacroRecipe({id:'budget',name:'Budget',steps:[{op:'merge_files',donorFileIds:['large']},{op:'rotate_pages',selector:{mode:'all'},degrees:90}]},{...ctx,donorFiles:{large:ctx.workingBytes},options:{resourceLimits:{maxDonorBytes:1}}});
    expect(result.success,result.logs.join(' ')).toBe(true);
    expect(result.logs.join(' ')).toContain('configured per-step byte limit');
    expect((await PDFDocument.load(result.finalBytes)).getPage(0).getRotation().angle).toBe(90);
  });
  it('retains the source and reports unchanged output when every donor is missing', async () => {
    const ctx = await context();
    const result = await executeMacroRecipe({id:'missing',name:'Missing',steps:[{op:'merge_files',donorFileIds:['missing']}]},ctx);
    expect(result.outcome).toBe('no_changes_applied');
    expect(result.finalBytes).toBe(ctx.workingBytes);
    expect((await PDFDocument.load(result.finalBytes)).getPageCount()).toBe(2);
  });
  it('uses current page positions only when configured and retains a warning', async () => {
    const result = await executeMacroRecipe({id:'recover',name:'Recover',pageTargetRecovery:'use-current-document',steps:[
      {op:'insert_pdf',donorFileId:'missing',atIndex:0},
      {op:'rotate_pages',selector:{mode:'list',pages:[2]},degrees:90},
    ]},await context());
    expect(result.stepResults.map(s=>s.status)).toEqual(['warning','warning']);
    expect(result.logs.join(' ')).toContain('Configured recovery');
    expect((await PDFDocument.load(result.finalBytes)).getPage(1).getRotation().angle).toBe(90);
  });
  it('retains prior and later independent changes when a configuration is invalid', async () => {
    const result = await executeMacroRecipe({ id:'p', name:'Partial', steps:[
      { op:'rotate_pages', selector:{mode:'current'}, degrees:90 },
      { op:'draw_text_on_pages', selector:{mode:'all'}, text:'invalid', x:0, y:0, fontSize:0 },
      { op:'extract_pages', selector:{mode:'all'}, outputName:'copy.pdf' },
    ] } as MacroRecipe, await context());
    expect(result.success).toBe(true);
    expect(result.outcome).toBe('partially_completed');
    expect(result.stepResults.map(s=>s.status)).toEqual(['success','error','success']);
    expect(result.outputFiles).toHaveLength(1);
    expect((await PDFDocument.load(result.finalBytes)).getPage(0).getRotation().angle).toBe(90);
  });
  it('uses an explicit refreshed selection after partial structural work',async()=>{
    const ctx=await context();
    const result=await executeMacroRecipe({id:'selection-recovery',name:'Selection recovery',pageTargetRecovery:'use-current-document',steps:[
      {op:'merge_files',donorFileIds:['missing']},
      {op:'select_pages',selector:{mode:'list',pages:[2]}},
      {op:'rotate_pages',selector:{mode:'selected'},degrees:90},
    ]},ctx);
    expect(result.success,result.logs.join(' ')).toBe(true);
    expect(result.selectedPages).toEqual([2]);
    expect((await PDFDocument.load(result.finalBytes)).getPages().map(p=>p.getRotation().angle)).toEqual([0,90]);
  });
  it('does not guess a positional target after a missing structural source', async () => {
    const result = await executeMacroRecipe({ id:'p', name:'Dependent', steps:[
      { op:'insert_pdf', donorFileId:'missing', atIndex:0 },
      { op:'rotate_pages', selector:{mode:'list',pages:[2]}, degrees:90 },
      { op:'extract_pages', selector:{mode:'all'}, outputName:'copy.pdf' },
    ] }, await context());
    expect(result.outcome).toBe('partially_completed');
    expect(result.stepResults.map(s=>s.status)).toEqual(['warning','error','success']);
    expect(result.outputFiles).toHaveLength(1);
    expect((await PDFDocument.load(result.finalBytes)).getPage(1).getRotation().angle).toBe(0);
  });
});
