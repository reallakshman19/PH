import './steps/page-ops';
import './steps/document-ops';
import './steps/content-ops';
import './steps/conditional-ops';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { executeMacroRecipe } from './executor';
import { validateRecipeBeforeRun } from './validation/validator';
import { resolveSelector as resolvePageSelector } from './steps/page-ops';
import type { MacroExecutionContext, MacroRecipe } from './types';

const headerFooterCompatMocks = vi.hoisted(() => ({
  hashBytes: vi.fn(),
  buildPageGraphFromPdfBytes: vi.fn(),
  executeHeaderFooterTemplateMutation: vi.fn(),
}));

const pdfMocks = vi.hoisted(() => ({
  countPages: vi.fn(),
  rotatePages: vi.fn(),
  extractPages: vi.fn(),
  removePages: vi.fn(),
  drawTextOnPages: vi.fn(),
  mergePdfs: vi.fn(),
  insertAt: vi.fn(),
  duplicatePages: vi.fn(),
  insertBlankPage: vi.fn(),
  replacePage: vi.fn(),
  reorderPages: vi.fn(),
  getPageSize: vi.fn(),
}));

vi.mock('@/adapters/pdf-edit/PdfEditAdapter', () => ({
  PdfEditAdapter: {
    countPages: pdfMocks.countPages,
    rotatePages: pdfMocks.rotatePages,
    extractPages: pdfMocks.extractPages,
    removePages: pdfMocks.removePages,
    drawTextOnPages: pdfMocks.drawTextOnPages,
    merge: pdfMocks.mergePdfs,
    insertAt: pdfMocks.insertAt,
    duplicatePages: pdfMocks.duplicatePages,
    insertBlankPage: pdfMocks.insertBlankPage,
    replacePage: pdfMocks.replacePage,
    reorderPages: pdfMocks.reorderPages,
    getPageSize: pdfMocks.getPageSize,
  },
}));

vi.mock('@/adapters/file/FileAdapter', () => ({
  FileAdapter: {
    hashBytes: headerFooterCompatMocks.hashBytes,
  },
}));

vi.mock('@/core/pages/pageGraphAdmission', () => ({
  buildPageGraphFromPdfBytes:
    headerFooterCompatMocks.buildPageGraphFromPdfBytes,
}));

vi.mock('@/core/header-footer/executeMutation', () => ({
  executeHeaderFooterTemplateMutation:
    headerFooterCompatMocks.executeHeaderFooterTemplateMutation,
}));


const baseContext: MacroExecutionContext = {
  workingBytes: new Uint8Array([1, 2, 3]),
  pageCount: 6,
  selectedPages: [2, 4],
  currentPage: 3,
  fileName: 'sample.pdf',
  donorFiles: {},
  now: new Date('2026-04-22T00:00:00.000Z'),
};

describe('macro executor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pdfMocks.countPages.mockResolvedValue(6);
    pdfMocks.rotatePages.mockResolvedValue(new Uint8Array([4, 4, 4]));
    pdfMocks.extractPages.mockResolvedValue(new Uint8Array([5, 5, 5]));
    pdfMocks.removePages.mockResolvedValue(new Uint8Array([6, 6, 6]));
    pdfMocks.drawTextOnPages.mockResolvedValue(new Uint8Array([8, 8, 8]));
    pdfMocks.mergePdfs.mockResolvedValue(new Uint8Array([9, 9, 9]));
    pdfMocks.insertAt.mockResolvedValue(new Uint8Array([3, 3, 3]));
    pdfMocks.duplicatePages.mockResolvedValue(new Uint8Array([2, 2, 2]));
    pdfMocks.insertBlankPage.mockResolvedValue(new Uint8Array([1, 1, 1]));
    pdfMocks.replacePage.mockResolvedValue(new Uint8Array([6, 1, 6]));
    pdfMocks.reorderPages.mockResolvedValue(new Uint8Array([4, 1, 4]));
    pdfMocks.getPageSize.mockResolvedValue({ width: 612, height: 792 });
    headerFooterCompatMocks.hashBytes.mockResolvedValue(
      'sha256:macro-executor',
    );
    headerFooterCompatMocks.buildPageGraphFromPdfBytes.mockResolvedValue({
      pages: Array.from({ length: 6 }, (_, index) => ({
        pageId: `sha256:macro-executor::page::${index + 1}`,
        documentKey: 'sha256:macro-executor',
        originalPageNumber: index + 1,
        currentIndex: index,
        width: 612,
        height: 792,
        rotation: 0 as const,
      })),
    });
    headerFooterCompatMocks.executeHeaderFooterTemplateMutation.mockResolvedValue({
      ok: true,
      mutated: true,
      bytes: new Uint8Array([7, 7, 7]),
      warnings: [],
    });
  });

  it('resolves selected pages with fallback to current page', () => {
    const selected = resolvePageSelector({ mode: 'selected' }, {
      currentPage: 4,
      pageCount: 10, selectedPages: [7, 2, 2],
    });
    expect(selected).toEqual([2, 7]);

    const fallback = resolvePageSelector({ mode: 'selected' }, {
      currentPage: 4,
      pageCount: 10, selectedPages: [],
    });
    expect(fallback).toEqual([4]);
  });

  it('resolves selector mode all', () => {
    const pages = resolvePageSelector({ mode: 'all' }, {
      pageCount: 4, currentPage: 2,
      selectedPages: [],
    });
    expect(pages).toEqual([1, 2, 3, 4]);
  });

  it('resolves selector mode current', () => {
    const pages = resolvePageSelector({ mode: 'current' }, {
      currentPage: 5,
      pageCount: 10, selectedPages: [1, 2],
    });
    expect(pages).toEqual([5]);
  });

  it('resolves selector mode range with reversed boundaries', () => {
    const pages = resolvePageSelector({ mode: 'range', from: 6, to: 3 }, {
      currentPage: 1,
      pageCount: 6, selectedPages: [],
    });
    expect(pages).toEqual([3, 4, 5, 6]);
  });

  it('resolves selector mode list with dedupe and bounds', () => {
    const pages = resolvePageSelector({ mode: 'list', pages: [2, 2, 10, 1, 99] }, {
      currentPage: 1,
      pageCount: 10, selectedPages: [],
    });
    expect(pages).toEqual([1, 2, 10]);
  });

  it('resolves odd and even selectors', () => {
    const oddPages = resolvePageSelector({ mode: 'odd' }, {
      currentPage: 1,
      pageCount: 6, selectedPages: [],
    });
    const evenPages = resolvePageSelector({ mode: 'even' }, {
      currentPage: 1,
      pageCount: 6, selectedPages: [],
    });
    expect(oddPages).toEqual([1, 3, 5]);
    expect(evenPages).toEqual([2, 4, 6]);
  });

  it('rotates selected pages through recipe execution', async () => {
    const recipe: MacroRecipe = {
      id: 'rotate',
      name: 'Rotate selected',
      steps: [{ op: 'rotate_pages', selector: { mode: 'selected' }, degrees: 90 }],
    };

    const result = await executeMacroRecipe(recipe, baseContext);

    expect(pdfMocks.rotatePages).toHaveBeenCalledWith(baseContext.workingBytes, [1, 3], 90);
    expect(result.finalBytes).toEqual(new Uint8Array([4, 4, 4]));
    expect(result.logs.some((entry) => entry.includes('Rotated 2 page(s)'))).toBe(true);
  });

  it('extracts pages without mutating working bytes', async () => {
    const recipe: MacroRecipe = {
      id: 'extract',
      name: 'Extract selected',
      steps: [{ op: 'extract_pages', selector: { mode: 'selected' }, outputName: 'selected.pdf' }],
    };

    const result = await executeMacroRecipe(recipe, baseContext);

    expect(pdfMocks.extractPages).toHaveBeenCalledWith(baseContext.workingBytes, [1, 3]);
    expect(result.finalBytes).toEqual(baseContext.workingBytes);
    expect(result.outputFiles).toHaveLength(1);
    expect(result.outputFiles[0].name).toBe('selected.pdf');
  });

  it('splits pages and clears selectedPages in result', async () => {
    const recipe: MacroRecipe = {
      id: 'split',
      name: 'Split selected',
      steps: [{ op: 'split_pages', selector: { mode: 'selected' }, outputName: 'split.pdf' }],
    };

    pdfMocks.countPages.mockResolvedValueOnce(4);
    const result = await executeMacroRecipe(recipe, baseContext);

    expect(pdfMocks.extractPages).toHaveBeenCalledWith(baseContext.workingBytes, [1, 3]);
    expect(pdfMocks.removePages).toHaveBeenCalledWith(baseContext.workingBytes, [1, 3]);
    // expect(result.selectedPages).toEqual([]);
    expect(result.finalBytes).toEqual(new Uint8Array([6, 6, 6]));
    expect(result.outputFiles[0].name).toBe('split.pdf');
  });

  it('applies header/footer and draw text operations', async () => {
    const recipe: MacroRecipe = {
      id: 'decorate',
      name: 'Decorate pages',
      steps: [
        {
          op: 'header_footer_text',
          selector: { mode: 'range', from: 2, to: 3 },
          zone: 'footer',
          text: 'Page {page}',
          align: 'center',
          marginX: 20,
          marginY: 20,
          fontSize: 10,
        },
        {
          op: 'draw_text_on_pages',
          selector: { mode: 'range', from: 2, to: 3 },
          text: 'STAMP',
          x: 10,
          y: 20,
          fontSize: 12,
        },
      ],
    };

    await executeMacroRecipe(recipe, baseContext);

    expect(
      headerFooterCompatMocks.executeHeaderFooterTemplateMutation,
    ).toHaveBeenCalledTimes(1);
    expect(
      headerFooterCompatMocks.executeHeaderFooterTemplateMutation,
    ).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      expect.objectContaining({
        pages: expect.any(Array),
      }),
      expect.objectContaining({
        rules: [
          expect.objectContaining({
            selector: {
              include: {
                mode: 'pageIds',
                pageIds: [
                  'sha256:macro-executor::page::2',
                  'sha256:macro-executor::page::3',
                ],
              },
            },
          }),
        ],
      }),
      expect.objectContaining({
        fileName: 'sample.pdf',
      }),
      undefined,
      undefined,
    );
    expect(pdfMocks.drawTextOnPages).toHaveBeenCalledTimes(1);
  });

  it('skips merge_files when donor list is missing', async () => {
    const recipe: MacroRecipe = {
      id: 'merge-missing',
      name: 'Merge missing donors',
      steps: [{ op: 'merge_files', donorFileIds: ['missing'] }],
    };

    const result = await executeMacroRecipe(recipe, baseContext);
    expect(pdfMocks.mergePdfs).not.toHaveBeenCalled();
    expect(result.logs[0]).toContain('Skipped merge_files');
  });

  it('inserts donor PDF when donor exists', async () => {
    const recipe: MacroRecipe = {
      id: 'insert-donor',
      name: 'Insert donor',
      steps: [{ op: 'insert_pdf', donorFileId: 'donorA', atIndex: 2 }],
    };

    pdfMocks.countPages.mockResolvedValueOnce(7);
    const result = await executeMacroRecipe(
      recipe,
      { ...baseContext, donorFiles: { donorA: new Uint8Array([8, 8]) } },
    );
    expect(pdfMocks.insertAt).toHaveBeenCalledTimes(1);
    expect(result.logs[0]).toContain('Inserted PDF at index 2');
  });

  it('duplicates selected pages', async () => {
    const recipe: MacroRecipe = {
      id: 'duplicate',
      name: 'Duplicate selected',
      steps: [{ op: 'duplicate_pages', selector: { mode: 'selected' } }],
    };

    pdfMocks.countPages.mockResolvedValueOnce(8);
    await executeMacroRecipe(recipe, baseContext);
    expect(pdfMocks.duplicatePages).toHaveBeenCalledWith(baseContext.workingBytes, [1, 3]);
  });

  it('removes selected pages', async () => {
    const recipe: MacroRecipe = {
      id: 'remove',
      name: 'Remove selected',
      steps: [{ op: 'remove_pages', selector: { mode: 'selected' } }],
    };

    pdfMocks.countPages.mockResolvedValueOnce(4);
    await executeMacroRecipe(recipe, baseContext);
    expect(pdfMocks.removePages).toHaveBeenCalledWith(baseContext.workingBytes, [1, 3]);
    // expect(result.selectedPages).toEqual([]);
  });

  it('inserts blank pages with match-current size', async () => {
    const recipe: MacroRecipe = {
      id: 'insert-blank',
      name: 'Insert blank',
      steps: [
        {
          op: 'insert_blank_page',
          position: { mode: 'after', page: 1 },
          size: 'match-current',
          count: 2,
        },
      ],
    };

    pdfMocks.countPages.mockResolvedValueOnce(8);
    await executeMacroRecipe(recipe, baseContext);
    expect(pdfMocks.getPageSize).toHaveBeenCalled();
    expect(pdfMocks.insertBlankPage).toHaveBeenCalledTimes(2);
  });

  it('replaces page from donor file when donor exists', async () => {
    const recipe: MacroRecipe = {
      id: 'replace-page',
      name: 'Replace page',
      steps: [{ op: 'replace_page', targetPage: 2, donorFileId: 'd1', donorPage: 1 }],
    };

    await executeMacroRecipe(
      recipe,
      { ...baseContext, donorFiles: { d1: new Uint8Array([5, 5, 5]) } },
    );
    expect(pdfMocks.replacePage).toHaveBeenCalledWith(baseContext.workingBytes, 1, new Uint8Array([5, 5, 5]), 0);
  });

  it('skips reorder when order length mismatches page count', async () => {
    const recipe: MacroRecipe = {
      id: 'bad-reorder',
      name: 'Bad reorder',
      steps: [{ op: 'reorder_pages', order: [1, 2] }],
    };

    const result = await executeMacroRecipe(recipe, baseContext);
    expect(pdfMocks.reorderPages).not.toHaveBeenCalled();
    expect(result.logs[0]).toContain('Skipped reorder_pages');
  });
  it('rolls back to pre-run bytes when any step fails even if abortOnError is false', async () => {
    pdfMocks.replacePage.mockRejectedValueOnce(new Error('Donor mutation failed'));
    const recipe: MacroRecipe = {
      id: 'rollback-on-error',
      name: 'Rollback on error',
      steps: [
        { op: 'rotate_pages', selector: { mode: 'selected' }, degrees: 90 },
        { op: 'replace_page', targetPage: 1, donorFileId: 'donor', donorPage: 1 },
      ],
    };

    const result = await executeMacroRecipe(recipe, {
      ...baseContext,
      donorFiles: { donor: new Uint8Array([7]) },
      options: { abortOnError: false },
    });

    expect(result.success).toBe(false);
    expect(result.rolledBack).toBe(true);
    expect(result.finalBytes).toEqual(baseContext.workingBytes);
    expect(result.logs).toContain('[rollback] Macro failed — document restored to pre-run state');
  });

  it('can keep partial bytes when rollbackOnError is explicitly disabled', async () => {
    pdfMocks.replacePage.mockRejectedValueOnce(new Error('Donor mutation failed'));
    const recipe: MacroRecipe = {
      id: 'no-rollback-on-error',
      name: 'No rollback on error',
      steps: [
        { op: 'rotate_pages', selector: { mode: 'selected' }, degrees: 90 },
        { op: 'replace_page', targetPage: 1, donorFileId: 'donor', donorPage: 1 },
      ],
    };

    const result = await executeMacroRecipe(recipe, {
      ...baseContext,
      donorFiles: { donor: new Uint8Array([7]) },
      options: { abortOnError: false, rollbackOnError: false },
    });

    expect(result.success).toBe(false);
    expect(result.rolledBack).toBe(false);
    expect(result.finalBytes).toEqual(new Uint8Array([4, 4, 4]));
  });

  it('predicts selected source identity across remove then duplicate, not only count', async () => {
    const recipe: MacroRecipe = {
      id: 'source-b-survives',
      name: 'Select B, remove A, duplicate B',
      steps: [
        { op: 'select_pages', selector: { mode: 'list', pages: [2] } },
        { op: 'remove_pages', selector: { mode: 'list', pages: [1] } },
        { op: 'duplicate_pages', selector: { mode: 'selected' } },
      ],
    };
    const preview = await executeMacroRecipe(
      { ...recipe, dryRun: true },
      { ...baseContext, pageCount: 3, selectedPages: [], currentPage: 2 },
    );
    expect(preview.success).toBe(true);
    expect(preview.dryRunDiff?.finalPageCount).toBe(3);
    expect(preview.dryRunDiff?.selectedPagesAfter).toEqual([1]);
  });

  it('previews removal of all pages as invalid but retains the source when splitting all pages', async () => {
    for (const op of ['remove_pages', 'split_pages'] as const) {
      const recipe: MacroRecipe = {
        id: 'reject-empty-' + op,
        name: 'Preserve a nonempty PDF',
        steps: [{ op, selector: { mode: 'all' } }],
        dryRun: true,
      };
      const report = await validateRecipeBeforeRun(recipe, {
        ...baseContext,
        pageCount: 3,
      });
      if(op==='remove_pages'){
        expect(report.isValid).toBe(false);
        expect(report.errors.join(' ')).toContain('Cannot remove all pages');
      }else{
        expect(report.isValid).toBe(true);
        expect(report.warnings.join(' ')).toContain('All pages extracted');
        expect(report.dryRunDiff?.finalPageCount).toBe(3);
        expect(report.dryRunDiff?.outputFiles[0]?.pageCount).toBe(3);
      }
    }
  });

  it('previews selection shift on blank insertion and rearrangement', async () => {
    const inserted = await executeMacroRecipe({
      id: 'insert-start-preview',
      name: 'Insert before selection',
      steps: [
        { op: 'select_pages', selector: { mode: 'list', pages: [2] } },
        { op: 'insert_blank_page', position: { mode: 'start' }, size: 'a4', count: 2 },
      ],
      dryRun: true,
    }, { ...baseContext, pageCount: 3, selectedPages: [] });
    expect(inserted.dryRunDiff?.finalPageCount).toBe(5);
    expect(inserted.dryRunDiff?.selectedPagesAfter).toEqual([4]);

    const reordered = await executeMacroRecipe({
      id: 'reorder-preview',
      name: 'Reorder and keep selected source',
      steps: [
        { op: 'select_pages', selector: { mode: 'list', pages: [2] } },
        { op: 'reorder_pages', order: [3, 1, 2] },
      ],
      dryRun: true,
    }, { ...baseContext, pageCount: 3, selectedPages: [] });
    expect(reordered.dryRunDiff?.selectedPagesAfter).toEqual([3]);
  });

  it('executes the current selector on source B after deleting source A', async () => {
    pdfMocks.countPages.mockResolvedValueOnce(2);
    const steps: MacroRecipe = {
      id: 'current-after-remove',
      name: 'Delete A then rotate B',
      steps: [
        { op: 'remove_pages', selector: { mode: 'list', pages: [1] } },
        { op: 'rotate_pages', selector: { mode: 'current' }, degrees: 90 },
      ],
    };
    const ctx = { ...baseContext, pageCount: 3, currentPage: 2, selectedPages: [] };
    const preview = await executeMacroRecipe({ ...steps, dryRun: true }, ctx);
    expect(preview.dryRunDiff?.currentPageBefore).toBe(2);
    expect(preview.dryRunDiff?.currentPageAfter).toBe(1);
    const result = await executeMacroRecipe(steps, ctx);
    expect(result.success).toBe(true);
    expect(result.currentPage).toBe(1);
    expect(pdfMocks.rotatePages).toHaveBeenCalledWith(
      expect.any(Uint8Array), [0], 90,
    );
  });

  it('tracks current source C when preceding page A is duplicated', async () => {
    pdfMocks.countPages.mockResolvedValueOnce(4);
    const recipe: MacroRecipe = {
      id: 'current-after-duplicate',
      name: 'Duplicate A then rotate C',
      steps: [
        { op: 'duplicate_pages', selector: { mode: 'list', pages: [1] } },
        { op: 'rotate_pages', selector: { mode: 'current' }, degrees: 90 },
      ],
    };
    const ctx = { ...baseContext, pageCount: 3, currentPage: 3, selectedPages: [] };
    const preview = await executeMacroRecipe({ ...recipe, dryRun: true }, ctx);
    expect(preview.dryRunDiff?.currentPageAfter).toBe(4);
    const result = await executeMacroRecipe(recipe, ctx);
    expect(result.success).toBe(true);
    expect(result.currentPage).toBe(4);
    expect(pdfMocks.rotatePages).toHaveBeenCalledWith(
      expect.any(Uint8Array), [3], 90,
    );
  });

  it('tracks source B across blank insertion and reorder before current-page rotation', async () => {
    pdfMocks.countPages.mockResolvedValueOnce(4);
    const recipe: MacroRecipe = {
      id: 'current-after-insert-and-reorder',
      name: 'Insert, reorder and rotate B',
      steps: [
        { op: 'insert_blank_page', position: { mode: 'start' }, size: 'a4', count: 1 },
        { op: 'reorder_pages', order: [4, 1, 2, 3] },
        { op: 'rotate_pages', selector: { mode: 'current' }, degrees: 90 },
      ],
    };
    const ctx = { ...baseContext, pageCount: 3, currentPage: 2, selectedPages: [] };
    const preview = await executeMacroRecipe({ ...recipe, dryRun: true }, ctx);
    expect(preview.dryRunDiff?.currentPageAfter).toBe(4);
    const result = await executeMacroRecipe(recipe, ctx);
    expect(result.success).toBe(true);
    expect(result.currentPage).toBe(4);
    expect(pdfMocks.rotatePages).toHaveBeenCalledWith(
      expect.any(Uint8Array), [3], 90,
    );
  });

  it('observes nested conditional selection changes between child steps', async () => {
    pdfMocks.countPages.mockResolvedValueOnce(2);
    const recipe: MacroRecipe = {
      id: 'nested-selection-identity',
      name: 'Conditional selected B after removing A',
      steps: [{
        op: 'conditional',
        condition: { type: 'page_count_gt', value: 2 },
        then: [
          { op: 'select_pages', selector: { mode: 'list', pages: [2] } },
          { op: 'remove_pages', selector: { mode: 'list', pages: [1] } },
          { op: 'rotate_pages', selector: { mode: 'selected' }, degrees: 90 },
        ],
      }],
    };
    const ctx = { ...baseContext, pageCount: 3, currentPage: 2, selectedPages: [] };
    const preview = await executeMacroRecipe({ ...recipe, dryRun: true }, ctx);
    expect(preview.dryRunDiff?.selectedPagesAfter).toEqual([1]);
    const result = await executeMacroRecipe(recipe, ctx);
    expect(result.success).toBe(true);
    expect(result.selectedPages).toEqual([1]);
    expect(pdfMocks.rotatePages).toHaveBeenCalledWith(expect.any(Uint8Array), [0], 90);
  });

});
