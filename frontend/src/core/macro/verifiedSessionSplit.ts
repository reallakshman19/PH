import { runVerifiedSplit, type VerifiedSplitOutcome } from '@/core/document/verifiedSplitWorkflow';
import type { AddToastFn } from '@/core/document/fileSaveWorkflow';
import { useSessionStore } from '@/core/session/store';
import { sameMacroPreview, snapshotMacroPreview, type MacroPreviewIdentity } from './previewIdentity';
import { analyzeMacroWorkflowRisk } from './risk';
import { resolvePageSelector } from './steps/page-ops';
import { templateVarEngine } from './template-vars';
import type { MacroRecipe } from './types';
import { macroValidator } from './validator';
import {useWriterV2Store} from '@/core/writer-v2/writerV2Store';

/** Call directly from the Run click, before awaits can consume picker activation. */
export function tryVerifiedSessionSplit(
  recipe: MacroRecipe,
  notify: AddToastFn,
  options: { signal?: AbortSignal; expectedPreview?: MacroPreviewIdentity } = {},
): Promise<VerifiedSplitOutcome> | null {
  if (!analyzeMacroWorkflowRisk(recipe).destructiveOps.includes('split_pages')) return null;

  const step = recipe.steps[0];
  // Compound recipes use the normal detached runner and publish separate PDFs.
  if (recipe.steps.length !== 1 || step?.op !== 'split_pages' || step.enabled===false || step.outputKey || recipe.runtimeVariables) return null;
  const validation = macroValidator.validate(recipe);
  if (!validation.valid) return null; // Shared progressive executor reports operation diagnostics.

  const session = useSessionStore.getState();
  const writer=useWriterV2Store.getState();
  if(writer.documentMeta?.mode==='pdfOverlay'&&writer.currentDocumentFingerprint===session.documentKey&&writer.elements.length)return null; // Shared detached runner owns editable page outputs.
  const identity = snapshotMacroPreview(JSON.stringify(recipe), session);
  if (options.expectedPreview && !sameMacroPreview(options.expectedPreview, identity)) {
    return null; // Shared runner applies the configured source-identity recovery.
  }
  const { pageCount, selectedPages, fileName, viewState: { currentPage } } = session;
  const selector = step.selector;
  if ((selector.mode === 'range' && Math.max(selector.from, selector.to) > pageCount)
    || (selector.mode === 'list' && selector.pages.some((page) => page > pageCount))) {
    return null; // Shared selector resolution retains valid pages and reports warnings.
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
