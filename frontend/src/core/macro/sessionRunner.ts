import type { MacroRecipe } from './types';
import type { MacroResourceLimits } from './resourceBudget';
import { executeMacroRecipe, type MacroExecutionResult } from './executor';
import { useSessionStore } from '@/core/session/store';
import { useMacroOutputQueueStore } from './outputQueueStore';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import { commandBus } from '@/core/commands/bus';
import { materializePdfCommand } from '@/core/commands/types';
import { sameMacroPreview, snapshotMacroPreview, type MacroPreviewIdentity } from './previewIdentity';
import { analyzeMacroWorkflowRisk } from './risk';

export interface SessionMacroRunOptions {
  donorFiles?: Record<string, Uint8Array>;
  saveOutputs?: boolean;
  dryRun?: boolean;
  abortSignal?: AbortSignal;
  resourceLimits?: Partial<MacroResourceLimits>;
  now?: Date;
  /** Exact Test Run source identity; verified again after queue waiting. */
  expectedPreview?: MacroPreviewIdentity;
}

let runPromise: Promise<unknown> = Promise.resolve();

function failedBeforeCommit(
  result: MacroExecutionResult,
  message: string,
): MacroExecutionResult {
  return {
    ...result,
    status: 'failed',
    success: false,
    rolledBack: true,
    outputFiles: [],
    logs: [...result.logs, `[commit-failed] ${message}`],
  };
}

async function runMacroRecipeAgainstSessionNow(
  recipe: MacroRecipe,
  options?: SessionMacroRunOptions,
) {
  const session = useSessionStore.getState();

  if (!session.workingBytes || !session.fileName) {
    throw new Error('No active document in session');
  }

  const executionIdentity = snapshotMacroPreview(
    options?.expectedPreview?.recipeSignature ?? JSON.stringify(recipe),
    session,
  );
  if (
    options?.expectedPreview
    && !sameMacroPreview(options.expectedPreview, executionIdentity)
  ) {
    throw new Error('Document or selection changed after workflow Test Run; preview again.');
  }

  const dryRun = options?.dryRun === true || recipe.dryRun === true;
  const donorFiles = options?.donorFiles ?? {};
  const runtimeRecipe: MacroRecipe = dryRun
    ? {
        ...recipe,
        dryRun: true,
      }
    : recipe;

  const result = await executeMacroRecipe(
    runtimeRecipe,
    {
      workingBytes: session.workingBytes,
      pageCount: session.pageCount,
      selectedPages: session.selectedPages,
      currentPage: session.viewState.currentPage,
      fileName: session.fileName,
      donorFiles,
      now: options?.now ?? new Date(),
      options: {
        abortSignal: options?.abortSignal,
        resourceLimits: options?.resourceLimits,
      },
    },
  );

  const recoverCopy = (message: string): MacroExecutionResult => {
    const outputs = [...result.outputFiles, { name: 'Recovered-' + (session.fileName ?? 'workflow.pdf'), bytes: result.finalBytes }];
    useMacroOutputQueueStore.getState().enqueueOutputs(outputs, { sourceKind: 'macro', sourceDocumentKey: session.documentKey ?? undefined, sourceRecipeId: recipe.id });
    return { ...result, status: 'failed', success: false, outcome: 'not_completed', recoveryOutcome: 'recovered', rolledBack: true, outputFiles: outputs, logs: [...result.logs, '[recovered-copy] ' + message] };
  };
  if (!dryRun && result.recoveryOutcome === 'recovered' && result.outputFiles.length) {
    useMacroOutputQueueStore.getState().enqueueOutputs(result.outputFiles, {sourceKind:'macro',sourceDocumentKey:session.documentKey??undefined,sourceRecipeId:recipe.id});
    return result;
  }
  const executionSucceeded = result.status === undefined
    ? result.success !== false
    : result.status === 'success';

  if (!dryRun && executionSucceeded) {
    // A queued run may outlive the document or selection it originally read.
    // The command bus guards commit ownership; reject the stale source earlier.
    if (!sameMacroPreview(
      executionIdentity,
      snapshotMacroPreview(executionIdentity.recipeSignature, useSessionStore.getState()),
    )) {
      return recoverCopy('Document or selection changed; completed workflow retained as a separate copy.');
    }
    if (options?.abortSignal?.aborted) {
      return recoverCopy('Cancelled before commit; completed PDF retained separately.');
    }
    throwIfAborted(options?.abortSignal, 'macro session commit');

    if (options?.abortSignal?.aborted) {
      return recoverCopy('Cancelled before commit; completed PDF retained separately.');
    }

    const documentKey = session.documentKey;
    if (!documentKey) {
      return failedBeforeCommit(
        result,
        'The active document has no command identity.',
      );
    }

    const binaryResourceId = 'macro:final-bytes';
    const commitResult = await commandBus.execute({
      workingBytes: session.workingBytes,
      command: materializePdfCommand(
        {
          type: 'APPLY_WORKING_COPY',
          payload: {
            binaryResourceId,
            nextPageCount: result.stepResults
              .flatMap((stepResult) => stepResult.sideEffects)
              .filter((effect) => effect.type === 'page_count_changed')
              .at(-1)?.newCount
              ?? useSessionStore.getState().pageCount,
            reason: `Ran macro recipe ${recipe.name}`,
            macro: {
              recipeId: recipe.id,
              recipeName: recipe.name,
              stepCount: recipe.steps.length,
            },
            selectedPages: result.selectedPages,
            nextCurrentPage: result.currentPage,
            pageLineage: result.pageLineage,
          },
        },
        'macro-runner',
        documentKey,
      ),
      resources: {
        binaries: {
          [binaryResourceId]: result.finalBytes,
        },
      },
      signal: options?.abortSignal,
    });

    if (commitResult.outcome === 'recovered' && commitResult.artifacts?.length) {
      const recovered = commitResult.artifacts.filter(item => item.kind === 'pdf')
        .map(item => ({ name: item.name, bytes: item.bytes }));
      const outputFiles = [...result.outputFiles, ...recovered];
      // Recovery artifacts are explicitly queued, never automatically downloaded.
      // Even when saveOutputs is false, do not discard a completed recovery copy.
      useMacroOutputQueueStore.getState().enqueueOutputs(recovered, {
        sourceKind: 'macro', sourceDocumentKey: documentKey, sourceRecipeId: recipe.id,
      });
      if (options?.saveOutputs && result.outputFiles.length) useMacroOutputQueueStore.getState().enqueueOutputs(result.outputFiles, {
        sourceKind: 'macro', sourceDocumentKey: documentKey, sourceRecipeId: recipe.id,
      });
      return { ...result, status: 'failed', success: false, rolledBack: true, recoveryOutcome: 'recovered',
        outputFiles, logs: [...result.logs, '[recovered-copy] ' + commitResult.message] } satisfies MacroExecutionResult;
    }
    if (!commitResult.success) {
      if (commitResult.error?.code === 'CANCELLED') {
        return recoverCopy('Cancelled before commit; completed PDF retained separately.');
      }
      return failedBeforeCommit(
        result,
        commitResult.error?.message ?? commitResult.message,
      );
    }
  }

  if (!dryRun && options?.saveOutputs && executionSucceeded && result.outputFiles.length > 0) {
    // External filesystem/download writes are not transactional with the
    // document commit. Keep every output recoverable in the shared UI queue
    // instead of starting silent downloads that can fail after commit.
    useMacroOutputQueueStore.getState().enqueueOutputs(result.outputFiles, {
      sourceKind: 'macro',
      sourceDocumentKey: session.documentKey ?? undefined,
      sourceRecipeId: recipe.id,
    });
  }

  return result;
}

export async function runMacroRecipeAgainstSession(
  recipe: MacroRecipe,
  options?: SessionMacroRunOptions,
) {
  // Never permit the legacy executor to mutate a live document containing any
  // Split, even when called outside the built-in UI or with saveOutputs off.
  if (!options?.dryRun && !recipe.dryRun && analyzeMacroWorkflowRisk(recipe).destructiveOps.includes('split_pages')) {
    throw new Error('Run Split as a standalone workflow with a verified save. No pages were removed.');
  }
  const run = runPromise.then(() => runMacroRecipeAgainstSessionNow(recipe, options));
  runPromise = run.catch(() => undefined);
  return run;
}
