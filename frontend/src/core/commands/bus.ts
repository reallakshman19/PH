import { dispatchPdfCommand } from './dispatch';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { useToastStore } from '@/core/toast/store';
import { warn } from '@/core/logger/service';
import { isDocumentMutationOwnerCurrent } from '@/core/session/mutationOwner';
import { captureDocumentMutationOwner, type DocumentMutationOwner } from '@/core/session/mutationOwner';
import {
  enqueueDocumentOperation,
  resetDocumentOperationQueueForTests,
} from './documentOperationQueue';
import { validateCommand } from './validators';
import type {
  CommandExecutionInput,
  CommandResult,
} from './types';

function validationFailure(
  input: CommandExecutionInput,
  message: string,
): CommandResult {
  return {
    success: false,
    outcome: 'not_completed',
    commandId: input.command.id,
    commandType: input.command.type,
    source: input.command.source,
    mutated: false,
    message,
    error: {
      code: 'VALIDATION_FAILED',
      message,
    },
  };
}

async function executeNow(
  input: CommandExecutionInput,
  owner: DocumentMutationOwner,
): Promise<CommandResult> {
  const validation = validateCommand(input.command);
  if (!validation.ok) {
    return validationFailure(
      input,
      validation.errors.join(' '),
    );
  }
  const raw = await dispatchPdfCommand(input, owner);
  const result: CommandResult = { ...raw, outcome: raw.outcome ?? (raw.success ? (raw.warnings?.length ? 'completed_with_warnings' : 'completed') : 'not_completed') };
  if (result.warnings?.length) warn('session', 'Command completed with recovery warnings', {
    commandType: result.commandType, commandId: result.commandId, outcome: result.outcome,
    warnings: [...new Set(result.warnings)],
  });
  // Interactive callers download recovery output. API and macro callers get the artifact.
  if (result.outcome === 'recovered' && result.artifacts?.length
    && ['toolbar', 'thumbnail-menu', 'thumbnail-drag-drop', 'document-workspace', 'shortcut'].includes(input.command.source)
    && isDocumentMutationOwnerCurrent(owner)) {
    try {
      for (const artifact of result.artifacts) if (artifact.kind === 'pdf') FileAdapter.downloadBytes(artifact.bytes, artifact.name);
      useToastStore.getState().addToast({ type: 'info', title: 'Page operation recovered as copy', message: result.message + ' Download started; receipt is not verified.', duration: 20000 });
    } catch (cause) {
      useToastStore.getState().addToast({ type: 'error', title: 'Recovery delivery unavailable', message: String(cause) + '. Original document remains open.' });
    }
  }
  return result;
}

export const commandBus = {
  execute(input: CommandExecutionInput): Promise<CommandResult> {
    const owner = captureDocumentMutationOwner();
    return enqueueDocumentOperation(() => executeNow(input, owner));
  },
};

export function resetCommandBusForTests(): void {
  resetDocumentOperationQueueForTests();
}
