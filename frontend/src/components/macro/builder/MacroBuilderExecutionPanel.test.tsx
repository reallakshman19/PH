import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import type { MacroRecipe } from '@/core/macro/types';
import { useSessionStore } from '@/core/session/store';
import { validateRecipeBeforeRun } from '@/core/macro/validation/validator';
import { runMacroRecipeAgainstSession } from '@/core/macro/sessionRunner';
import { MacroBuilderExecutionPanel } from './MacroBuilderExecutionPanel';

vi.mock('@/core/macro/validation/validator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/macro/validation/validator')>();
  return {
    ...actual,
    validateRecipeBeforeRun: vi.fn(),
  };
});

vi.mock('@/core/macro/sessionRunner', () => ({
  runMacroRecipeAgainstSession: vi.fn(),
}));

const validateMock = vi.mocked(validateRecipeBeforeRun);
const runMock = vi.mocked(runMacroRecipeAgainstSession);

const recipe: MacroRecipe = {
  id: 'builder-execution',
  name: 'Builder Execution',
  steps: [
    {
      op: 'select_pages',
      selector: { mode: 'all' },
    },
  ],
};

const validPreflight = {
  isValid: true,
  errors: [],
  warnings: [],
  dryRunLogs: ['Would select all pages.'],
  dryRunDiff: {
    initialPageCount: 2,
    finalPageCount: 2,
    modifiedBytes: false,
    selectedPagesBefore: [],
    selectedPagesAfter: [1, 2],
    outputFiles: [],
    annotationChanges: { added: 0, updated: 0, deleted: 0 },
    writerChanges: { added: 0, updated: 0, deleted: 0 },
    warnings: [],
    logs: ['Would select all pages.'],
  },
};

describe('MacroBuilderExecutionPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.getState().clearDocument();
    useSessionStore.getState().openDocument({
      documentKey: 'builder-execution-doc',
      fileName: 'builder-execution.pdf',
      bytes: new Uint8Array([1, 2, 3, 4]),
      pageCount: 2,
    });

    validateMock.mockResolvedValue(validPreflight);
    runMock.mockResolvedValue({
      success: true,
      status: 'success',
      cancelled: false,
      timedOut: false,
      rolledBack: false,
      finalBytes: new Uint8Array([9, 9]),
      selectedPages: [1, 2],
      outputFiles: [],
      logs: ['Workflow executed.'],
      stepResults: [],
    });
  });

  it('Test Run performs dry-run preflight without executing the session runner', async () => {
    render(
      <MacroBuilderExecutionPanel
        recipe={recipe}
        validationValid
      />,
    );

    fireEvent.click(screen.getByTestId('macro-builder-test-run'));

    await waitFor(() => {
      expect(screen.getByTestId('macro-builder-preflight')).toBeInTheDocument();
    });

    expect(validateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'builder-execution',
        dryRun: true,
      }),
      expect.objectContaining({
        pageCount: 2,
        fileName: 'builder-execution.pdf',
      }),
    );
    expect(runMock).not.toHaveBeenCalled();
    expect(screen.getByText(/Test Run complete/i)).toBeInTheDocument();
    expect(screen.getByText('2 → 2')).toBeInTheDocument();
  });

  it('Run executes a non-dry-run workflow without mandatory preflight', async () => {
    render(
      <MacroBuilderExecutionPanel
        recipe={recipe}
        validationValid
      />,
    );

    fireEvent.click(screen.getByTestId('macro-builder-run'));

    await waitFor(() => {
      expect(runMock).toHaveBeenCalledTimes(1);
    });

    expect(runMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'builder-execution',
        dryRun: false,
      }),
      expect.objectContaining({
        saveOutputs: true,
        abortSignal: expect.any(AbortSignal),
      }),
    );

    await waitFor(() => {
      expect(screen.getByText(/active document was updated/i)).toBeInTheDocument();
    });
  });

  it('keeps Run available for destructive workflows and invalidates advisory preview after edits', async () => {
    const destructiveRecipe: MacroRecipe = {
      id: 'destructive-builder',
      name: 'Destructive Builder',
      steps: [
        {
          op: 'remove_pages',
          selector: { mode: 'selected' },
        },
      ],
    };

    const { rerender } = render(
      <MacroBuilderExecutionPanel
        recipe={destructiveRecipe}
        validationValid
      />,
    );

    expect(screen.getByTestId('macro-builder-preview-required')).toBeInTheDocument();
    expect(screen.getByTestId('macro-builder-run')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('macro-builder-test-run'));

    await waitFor(() => {
      expect(screen.getByTestId('macro-builder-run')).not.toBeDisabled();
    });

    rerender(
      <MacroBuilderExecutionPanel
        recipe={{
          ...destructiveRecipe,
          steps: [
            ...destructiveRecipe.steps,
            {
              op: 'insert_blank_page',
              position: { mode: 'end' },
              size: 'a4',
              count: 1,
            },
          ],
        }}
        validationValid
      />,
    );

    expect(screen.getByTestId('macro-builder-run')).not.toBeDisabled();
    expect(screen.queryByTestId('macro-builder-preflight')).not.toBeInTheDocument();
  });

  it('invalidates destructive preview when page selection changes', async () => {
    const risky: MacroRecipe = {
      id: 'selection-bound',
      name: 'Remove selected',
      steps: [{ op: 'remove_pages', selector: { mode: 'selected' } }],
    };
    render(<MacroBuilderExecutionPanel recipe={risky} validationValid />);
    fireEvent.click(screen.getByTestId('macro-builder-test-run'));
    await waitFor(() => expect(screen.getByTestId('macro-builder-preflight')).toBeInTheDocument());
    useSessionStore.getState().setSelectedPages([2]);
    await waitFor(() => expect(screen.queryByTestId('macro-builder-preflight')).not.toBeInTheDocument());
    expect(screen.getByTestId('macro-builder-run')).not.toBeDisabled();
    expect(runMock).not.toHaveBeenCalled();
  });

  it('invalidates preview when the same-key document is reopened with equal bytes', async () => {
    const risky: MacroRecipe = {
      id: 'reopen-bound',
      name: 'Remove selected',
      steps: [{ op: 'remove_pages', selector: { mode: 'selected' } }],
    };
    render(<MacroBuilderExecutionPanel recipe={risky} validationValid />);
    fireEvent.click(screen.getByTestId('macro-builder-test-run'));
    await waitFor(() => expect(screen.getByTestId('macro-builder-preflight')).toBeInTheDocument());
    const bytes = useSessionStore.getState().workingBytes;
    expect(bytes).toBeTruthy();
    useSessionStore.getState().openDocument({
      documentKey: 'builder-execution-doc',
      fileName: 'builder-execution.pdf',
      bytes: bytes!,
      pageCount: 2,
    });
    await waitFor(() => expect(screen.queryByTestId('macro-builder-preflight')).not.toBeInTheDocument());
    expect(screen.getByTestId('macro-builder-run')).not.toBeDisabled();
    expect(runMock).not.toHaveBeenCalled();
  });

  it('preserves the actual completion message after a successful working-copy commit', async () => {
    runMock.mockImplementationOnce(async () => {
      useSessionStore.setState({
        workingBytes: new Uint8Array([9, 8, 7, 6]),
        pageCount: 2,
      });
      return {
        success: true,
        status: 'success' as const,
        cancelled: false,
        timedOut: false,
        rolledBack: false,
        finalBytes: new Uint8Array([9, 8, 7, 6]),
        selectedPages: [1],
        currentPage: 1,
        outputFiles: [],
        logs: ['Working copy committed.'],
        stepResults: [],
      };
    });
    render(<MacroBuilderExecutionPanel recipe={recipe} validationValid />);
    fireEvent.click(screen.getByTestId('macro-builder-run'));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Workflow complete');
    });
    expect(screen.queryByTestId('macro-builder-preflight')).not.toBeInTheDocument();
  });

  it('allows Run after advisory preflight reports an error', async () => {
    validateMock.mockResolvedValueOnce({
      isValid: false,
      errors: ['Missing donor file ID donorA'],
      warnings: [],
      dryRunLogs: [],
    });

    render(
      <MacroBuilderExecutionPanel
        recipe={recipe}
        validationValid
      />,
    );

    fireEvent.click(screen.getByTestId('macro-builder-test-run'));
    await waitFor(() => expect(screen.getByText(/Missing donor file ID donorA/)).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('macro-builder-run'));
    await waitFor(() => expect(runMock).toHaveBeenCalledTimes(1));
  });

  it('disables Test Run and Run when there is no open PDF', () => {
    useSessionStore.getState().clearDocument();

    render(
      <MacroBuilderExecutionPanel
        recipe={recipe}
        validationValid
      />,
    );

    expect(screen.getByTestId('macro-builder-test-run')).toBeDisabled();
    expect(screen.getByTestId('macro-builder-run')).toBeDisabled();
    expect(screen.getByText(/Open a PDF to test or run/i)).toBeInTheDocument();
  });
});
