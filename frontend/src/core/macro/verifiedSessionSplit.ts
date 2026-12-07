import { runVerifiedSplit, type VerifiedSplitOutcome } from '@/core/document/verifiedSplitWorkflow';
import type { AddToastFn } from '@/core/document/fileSaveWorkflow';
import { useSessionStore } from '@/core/session/store';
import { sameMacroPreview, snapshotMacroPreview, type MacroPreviewIdentity } from './previewIdentity';
import { analyzeMacroWorkflowRisk } from './risk';
import { resolvePageSelector } from './steps/page-ops';
import { templateVarEngine } from './template-vars';
import type { MacroRecipe } from './types';
import { macroValidator } from './validator';

/** Call directly from the Run click, before awaits can consume picker activation. */
export function tryVerifiedSessionSplit(
  recipe: MacroRecipe,
  notify: AddToastFn,
  options: { signal?: AbortSignal; expectedPreview?: MacroPreviewIdentity } = {},
): Promise<VerifiedSplitOutcome> | null {
  if (!analyzeMacroWorkflowRisk(recipe).destructiveOps.includes('split_pages')) return null;

  const refuse = (reason: string): Promise<VerifiedSplitOutcome> => {
    const message = `No pages removed. ${reason}`;
    notify({ type: 'error', title: 'Split Not Completed', message });
    return Promise.resolve({ status: 'blocked', message });
  };
  const step = recipe.steps[0];
  // Compound recipes use the normal detached runner and publish separate PDFs.
  if (recipe.steps.length !== 1 || step?.op !== 'split_pages' || step.outputKey || recipe.runtimeVariables) return null;
  const validation = macroValidator.validate(recipe);
  if (!validation.valid) return refuse(validation.errors[0]?.message ?? 'Invalid Split workflow.');

  const session = useSessionStore.getState();
  const identity = snapshotMacroPreview(JSON.stringify(recipe), session);
  if (options.expectedPreview && !sameMacroPreview(options.expectedPreview, identity)) {
    return refuse('The document, selection or recipe changed after Test Run. Preview again.');
  }
  const { pageCount, selectedPages, fileName, viewState: { currentPage } } = session;
  const selector = step.selector;
  if ((selector.mode === 'range' && Math.max(selector.from, selector.to) > pageCount)
    || (selector.mode === 'list' && selector.pages.some((page) => page > pageCount))) {
    return refuse('The Split selector references pages outside this document.');
  }
  const pages = resolvePageSelector(selector, { pageCount, selectedPages, currentPage });
  // The detached runner can export all pages without attempting an empty PDF.
  if(pages.length===pageCount)return null;
  const vars = templateVarEngine.buildDefaultVars({ pageCount, fileName: fileName ?? undefined });
  const proposedName = (typeof step.outputName === 'string' ? templateVarEngine.expand(step.outputName, vars).trim() : '')
    || `split-${fileName ?? 'document.pdf'}`;
  const safeName = Array.from(proposedName.replace(/[\\/:*?"<>|]/g, '_'),
    (character) => character.charCodeAt(0) < 32 ? '_' : character).join('');
  const outputFileName = /\.pdf$/i.test(safeName) ? safeName : `${safeName}.pdf`;
  return runVerifiedSplit({
    pageIndices: pages.map((page) => page - 1),
    outputFileName,
    source: 'macro-runner',
    signal: options.signal,
    assertIntent: () => {
      if (!sameMacroPreview(identity, snapshotMacroPreview(identity.recipeSignature, useSessionStore.getState()))) {
        throw new Error('The document or selected pages changed during Macro Split. Try again.');
      }
    },
  }, notify);
}
