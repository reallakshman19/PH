import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { executeMacroRecipe } from './executor';
import type { MacroExecutionContext, MacroRecipe } from './types';

async function context(): Promise<MacroExecutionContext> {
  const doc = await PDFDocument.create(); doc.addPage([400,600]); doc.addPage([500,700]);
  return { workingBytes: await doc.save(), pageCount: 2, currentPage: 1, selectedPages: [1], fileName: 'base.pdf' };
}
describe('progressive production workflow', () => {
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
