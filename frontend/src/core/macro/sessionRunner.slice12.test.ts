import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MacroRecipe } from './types';
import { runMacroRecipeAgainstSession } from './sessionRunner';
import { useSessionStore } from '@/core/session/store';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { useMacroOutputQueueStore } from './outputQueueStore';

const { commandExecute } = vi.hoisted(() => ({ commandExecute: vi.fn() }));

vi.mock('@/core/commands/bus', () => ({
  commandBus: {
    execute: commandExecute,
  },
}));

vi.mock('@/adapters/file/FileAdapter', () => ({
  FileAdapter: {
    savePdfBytes: vi.fn(),
  },
}));

vi.mock('@/adapters/pdf-edit/PdfEditAdapter', () => ({
  PdfEditAdapter: {
    rotatePages: vi.fn(async () => new Uint8Array([9, 9, 9])),
    extractPages: vi.fn(async () => new Uint8Array([7, 7])),
  },
}));

const recipe: MacroRecipe = {
  id: 'rotate',
  name: 'Rotate',
  steps: [
    {
      op: 'rotate_pages',
      selector: {
        mode: 'current',
      },
      degrees: 90,
    },
  ],
};

describe('sessionRunner slice 12', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useMacroOutputQueueStore.getState().clearOutputs();

    useSessionStore.setState({
      workingBytes: new Uint8Array([1, 2, 3]),
      documentKey: 'sample-doc',
      pageCount: 1,
      selectedPageIds: [],
      selectedPages: [1],
      fileName: 'sample.pdf',
      viewState: {
        currentPageId: null,
        currentPage: 1,
        zoom: 100,
        fitMode: 'width',
        viewMode: 'continuous',
      },
    });
  });

  it('runs direct and nested Split workflows as separate outputs without mutating the source', async () => {
    const split = { op: 'split_pages', selector: { mode: 'current' } } as const;
    const recipes: MacroRecipe[] = [
      { id: 'direct', name: 'Direct', steps: [split] },
      { id: 'nested', name: 'Nested', steps: [
        ...recipe.steps,
        { op: 'conditional', condition: { type: 'page_count_gt', value: 0 }, then: [split] },
      ] },
    ];
    for (const compound of recipes) {
      const result=await runMacroRecipeAgainstSession(compound,{saveOutputs:false});
      expect(result.success).toBe(true);
      expect(result.publicationMode).toBe('separate_outputs');
      expect(result.outputFiles).toHaveLength(2);
    }
    expect(commandExecute).not.toHaveBeenCalled();
    expect(PdfEditAdapter.rotatePages).toHaveBeenCalled();
    expect(useSessionStore.getState().workingBytes).toEqual(new Uint8Array([1,2,3]));
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(4);
  });

  it('keeps explicit Split previews nonmutating even if the caller requests queued outputs', async () => {
    useSessionStore.setState({ pageCount: 3, selectedPages: [2] });
    const result = await runMacroRecipeAgainstSession({
      id: 'dry-split', name: 'Preview split', dryRun: true,
      steps: [{ op: 'split_pages', selector: { mode: 'selected' } }],
    }, { saveOutputs: true });
    expect(result.status).toBe('success');
    expect(result.dryRunDiff?.outputFiles).toHaveLength(1);
    expect(commandExecute).not.toHaveBeenCalled();
    expect(PdfEditAdapter.extractPages).not.toHaveBeenCalled();
    expect(useMacroOutputQueueStore.getState().outputs).toEqual([]);
  });

  it('dryRun option forces recipe dryRun and does not call adapter mutation', async () => {
    const result = await runMacroRecipeAgainstSession(recipe, {
      dryRun: true,
    });

    expect(result.success).toBe(true);
    expect(result.finalBytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(PdfEditAdapter.rotatePages).not.toHaveBeenCalled();
    expect(commandExecute).not.toHaveBeenCalled();
  });

  it('normal run commits successful result through the canonical command bus', async () => {
    commandExecute.mockResolvedValueOnce({
      success: true,
      mutated: true,
      message: 'ok',
    });

    const result = await runMacroRecipeAgainstSession(recipe);

    expect(result.success).toBe(true);
    expect(PdfEditAdapter.rotatePages).toHaveBeenCalled();
    expect(commandExecute).toHaveBeenCalledWith(expect.objectContaining({
      command: expect.objectContaining({
        type: 'APPLY_WORKING_COPY',
        source: 'macro-runner',
        documentKey: 'sample-doc',
        payload: expect.objectContaining({
          binaryResourceId: 'macro:final-bytes',
          macro: expect.objectContaining({
            recipeId: 'rotate',
            recipeName: 'Rotate',
          }),
        }),
      }),
      resources: {
        binaries: {
          'macro:final-bytes': new Uint8Array([9, 9, 9]),
        },
      },
    }));
  });


  it('queues every auxiliary PDF after commit without unsafe auto-save', async () => {
    commandExecute.mockResolvedValueOnce({ success: true, mutated: true, message: 'ok' });
    const extract: MacroRecipe = {
      id: 'extract-one',
      name: 'Extract current',
      steps: [{ op: 'extract_pages', selector: { mode: 'current' } }],
    };
    const result = await runMacroRecipeAgainstSession(extract, { saveOutputs: true });

    expect(result.success).toBe(true);
    expect(commandExecute).toHaveBeenCalledTimes(1);
    expect(FileAdapter.savePdfBytes).not.toHaveBeenCalled();
    const pending = useMacroOutputQueueStore.getState().outputs;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      sourceKind: 'macro',
      sourceDocumentKey: 'sample-doc',
      sourceRecipeId: 'extract-one',
      name: 'extracted-sample.pdf',
      bytes: new Uint8Array([7, 7]),
    });
  });

  it('queues a separate recovered working copy without reporting an in-place macro success', async () => {
    commandExecute.mockResolvedValueOnce({
      success: true, mutated: false, outcome: 'recovered', message: 'Original retained',
      artifacts: [{ kind: 'pdf', name: 'sample-macro-recovery.pdf', bytes: new Uint8Array([9,9,9]) }],
    });
    const result = await runMacroRecipeAgainstSession(recipe, { saveOutputs: false });
    expect(result.success).toBe(false);
    expect(result.recoveryOutcome).toBe('recovered');
    expect(result.outputFiles).toHaveLength(1);
    expect(useMacroOutputQueueStore.getState().outputs[0]).toMatchObject({
      name: 'sample-macro-recovery.pdf', sourceDocumentKey: 'sample-doc',
    });
    expect(useSessionStore.getState().workingBytes).toEqual(new Uint8Array([1,2,3]));
    expect(FileAdapter.savePdfBytes).not.toHaveBeenCalled();
  });

  it('recovers computed PDFs when the working-copy commit fails', async () => {
    commandExecute.mockResolvedValueOnce({
      success: false,
      mutated: false,
      error: { code: 'STALE_DOCUMENT', message: 'Source changed.' },
    });
    const extract: MacroRecipe = {
      id: 'extract-commit-failed',
      name: 'Extract on stale session',
      steps: [{ op: 'extract_pages', selector: { mode: 'current' } }],
    };
    const result = await runMacroRecipeAgainstSession(extract, { saveOutputs: true });
    expect(result.success).toBe(false);
    expect(result.recoveryOutcome).toBe('recovered');
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(2);
    expect(FileAdapter.savePdfBytes).not.toHaveBeenCalled();
  });

  it('retains completed work when the command bus rejects unexpectedly',async()=>{
    commandExecute.mockRejectedValueOnce(new Error('Command journal unavailable'));
    const result=await runMacroRecipeAgainstSession(recipe);
    expect(result.recoveryOutcome).toBe('recovered');
    expect(result.logs.join(' ')).toContain('Command journal unavailable');
    expect(useMacroOutputQueueStore.getState().outputs).toHaveLength(1);
  });

  it('does not reject completed work solely because the user changed selection', async () => {
    commandExecute.mockResolvedValueOnce({success:true,mutated:true,message:'ok'});
    vi.mocked(PdfEditAdapter.rotatePages).mockImplementationOnce(async()=>{
      useSessionStore.setState({selectedPages:[]});
      return new Uint8Array([9,9,9]);
    });
    const result=await runMacroRecipeAgainstSession(recipe);
    expect(result.success).toBe(true);
    expect(commandExecute).toHaveBeenCalledWith(expect.objectContaining({
      command:expect.objectContaining({payload:expect.objectContaining({selectedPages:[]})}),
    }));
  });

  it('does not dispatch a warning-only unbound donor result', async () => {
    const failedRecipe: MacroRecipe = {
      id: 'bad',
      name: 'Bad',
      steps: [
        {
          op: 'replace_page',
          targetPage: 1,
          donorFileId: 'missing',
          donorPage: 1,
        },
      ],
    };

    const result = await runMacroRecipeAgainstSession(failedRecipe);

    expect(result.outcome).toBe('no_changes_applied');
    expect(commandExecute).not.toHaveBeenCalled();
  });
});
