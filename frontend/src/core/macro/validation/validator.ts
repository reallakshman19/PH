import {isOutputReference} from '../resources/outputBindings';
import { resolveWorkflowResources } from '../resources/workflowAssets';
import type { MacroDryRunDiff, MacroRecipe, MacroExecutionContext } from '../types';
import { simulateMacroDryRun } from '../dry-run';

export interface PreflightReport {
  isValid: boolean;
  errors: string[];
  warnings: string[];
  dryRunLogs: string[];
  dryRunDiff?: MacroDryRunDiff;
}

export async function validateRecipeBeforeRun(
  recipe: MacroRecipe,
  ctx: Omit<MacroExecutionContext, 'workingBytes'>
): Promise<PreflightReport> {
  const errors: string[] = [];
  const resolved = await resolveWorkflowResources(recipe, ctx.donorFiles);
  ctx = { ...ctx, donorFiles: resolved.files };
  const warnings: string[] = [...resolved.warnings];
  const dryRunLogs: string[] = [];

  for (let i = 0; i < recipe.steps.length; i++) {
    const step = recipe.steps[i];
    if(step.enabled===false)continue;
    const prefix = `Step ${i + 1} (${step.op}):`;

    switch (step.op) {
      case 'insert_pdf':
        if (!isOutputReference(step.donorFileId) && !(ctx.donorFiles && ctx.donorFiles[step.donorFileId])) {
          warnings.push(`${prefix} Missing donor file ID '${step.donorFileId}'`);
        }
        break;
      case 'replace_page':
        if (!isOutputReference(step.donorFileId) && !(ctx.donorFiles && ctx.donorFiles[step.donorFileId])) {
          warnings.push(`${prefix} Missing donor file ID '${step.donorFileId}'`);
        }
        break;
      case 'merge_files':
        if (step.donorFileIds.length === 0) {
          warnings.push(`${prefix} No donor files provided to merge`);
        }
        step.donorFileIds.forEach(id => {
          if (!isOutputReference(id) && !(ctx.donorFiles && ctx.donorFiles[id])) {
            warnings.push(`${prefix} Missing donor file ID '${id}'`);
          }
        });
        break;
      case 'insert_blank_page':
        if (step.count && step.count < 1) {
          errors.push(`${prefix} Invalid blank page count`);
        }
        break;
    }
  }

  // Dry run simulation
  let dryRunDiff: MacroDryRunDiff | undefined;
  if (recipe.dryRun) {
    const report = await simulateMacroDryRun(recipe, {
      pageCount: ctx.pageCount,
      selectedPages: ctx.selectedPages,
      currentPage: ctx.currentPage,
      now: ctx.now,
      fileName: ctx.fileName,
      donorFiles: ctx.donorFiles,
    });
    dryRunDiff = report.diff;
    dryRunLogs.push(...report.diff.logs);
    warnings.push(...report.warnings);
    errors.push(...report.errors);
  }

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
    dryRunLogs,
    dryRunDiff,
  };
}
