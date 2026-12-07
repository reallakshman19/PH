import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { selectWorkflowDonorPages } from './donorPages';
import { executeMacroRecipe } from '../executor';
import type { MacroExecutionContext } from '../types';

async function pdf(widths: number[]) {
  const doc = await PDFDocument.create();
  for (const width of widths) doc.addPage([width, 792]);
  return doc.save();
}
async function widths(bytes: Uint8Array) {
  return (await PDFDocument.load(bytes)).getPages().map(page => page.getWidth());
}
describe('workflow donor page selection with real PDFs', () => {
  it('preserves explicit source order', async () => {
    const donor = await pdf([401, 402, 403]);
    expect(await widths(await selectWorkflowDonorPages(donor, '3, 1'))).toEqual([403, 401]);
  });
  it('rejects an impossible source range without modifying its input', async () => {
    const donor = await pdf([401, 402]);
    await expect(selectWorkflowDonorPages(donor, '5')).rejects.toThrow();
    expect(await widths(donor)).toEqual([401, 402]);
  });
  it('merges available sources, retains lineage, then executes another operation', async () => {
    const ctx: MacroExecutionContext = {
      workingBytes: await pdf([600]), pageCount: 1, selectedPages: [1], currentPage: 1,
      fileName: 'base.pdf', donorFiles: { drawings: await pdf([401, 402, 403]), cover: await pdf([701]) },
    };
    const result = await executeMacroRecipe({ id: 'merge-real', name: 'Merge', steps: [
      { op: 'merge_files', donorFileIds: ['drawings', 'missing', 'cover'], donorPageRanges: { drawings: '3, 1' } },
      { op: 'select_pages', selector: { mode: 'all' } },
    ] }, ctx);
    expect(result.success).toBe(true);
    expect(result.stepResults[0].status).toBe('warning');
    expect(await widths(result.finalBytes)).toEqual([600, 403, 401, 701]);
    expect(result.pageLineage?.map(page => page.sourceIndex)).toEqual([0, null, null, null]);
    expect(result.selectedPages).toEqual([1, 2, 3, 4]);
  });
  it('inserts selected donor pages and preserves their order', async () => {
    const ctx: MacroExecutionContext = {
      workingBytes: await pdf([600, 601]), pageCount: 2, selectedPages: [2], currentPage: 2,
      fileName: 'base.pdf', donorFiles: { drawings: await pdf([401, 402, 403]) },
    };
    const result = await executeMacroRecipe({ id: 'insert-real', name: 'Insert', steps: [
      { op: 'insert_pdf', donorFileId: 'drawings', donorPageRange: '3, 1', atIndex: 1 },
    ] }, ctx);
    expect(result.success).toBe(true);
    expect(await widths(result.finalBytes)).toEqual([600, 403, 401, 601]);
    expect(result.selectedPages).toEqual([4]);
  });
});
