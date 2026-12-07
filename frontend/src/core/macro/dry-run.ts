import {workflowVariableEntries} from './runtimeVariables';
import {isOutputReference} from './resources/outputBindings';
import { outputAlias } from './resources/outputBindings';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { parsePageRangeString } from '@/core/pages/pageRangeParser';
import type {
  MacroCondition,
  MacroDryRunDiff,
  InsertPosition,
  MacroDryRunReport,
  MacroRecipe,
  MacroStep,
  PageSelector,
} from './types';
import { useSessionStore } from '@/core/session/store';
import {
  resolvePageSelector,
  remapSelectionAfterRemoval,
  remapSelectionAfterDuplication,
  remapSelectionAfterReorder,
  remapCurrentAfterRemoval,
  remapCurrentAfterDuplication,
  remapCurrentAfterReorder,
} from './steps/page-ops';
import { templateVarEngine } from './template-vars';

export async function simulateMacroDryRun(
  recipe: MacroRecipe,
  ctx: {
    workingBytes?: Uint8Array;
    pageCount?: number;
    selectedPages?: number[];
    currentPage?: number;
    fileName?: string;
    now?: Date;
    donorFiles?: Record<string, Uint8Array>;
  },
): Promise<MacroDryRunReport> {
  const sessionState = useSessionStore.getState();
  const initialPageCount = ctx.pageCount ?? sessionState.pageCount ?? 0;
  const initialSelectedPages = ctx.selectedPages ?? sessionState.selectedPages ?? [];
  const initialCurrentPage = ctx.currentPage ?? sessionState.viewState.currentPage;
  let currentPage = initialCurrentPage;
  const fileName = ctx.fileName ?? sessionState.fileName ?? '';
  const templateVars = templateVarEngine.buildDefaultVars({
    fileName,
    pageCount: initialPageCount,
    now: ctx.now,
  });

  Object.assign(templateVars,Object.fromEntries(workflowVariableEntries(recipe)));
  const errors: string[] = [];
  const warnings: string[] = [];
  const logs: string[] = [];
  const donorCounts = new Map<string, number>();
  const producedAliases=new Set<string>();
  function publishOutput(step:MacroStep,count:number){const alias=outputAlias(step);if(!alias)return;if(producedAliases.has(alias)){donorCounts.delete(alias);warnings.push('Ambiguous output binding: '+alias);}else{producedAliases.add(alias);donorCounts.set(alias,count);}}
  const countByBytes=new Map<Uint8Array,Promise<number|undefined>>();
  async function donorPageCount(id:string):Promise<number|undefined>{
    if(donorCounts.has(id)||isOutputReference(id))return donorCounts.get(id);
    const bytes=ctx.donorFiles?.[id];
    if(!bytes)return undefined;
    if(!countByBytes.has(bytes))countByBytes.set(bytes,PdfEditAdapter.countPages(bytes).catch(()=>undefined));
    const count=await countByBytes.get(bytes);
    if(count!==undefined)donorCounts.set(id,count);
    return count;
  }
  const outputFiles: import('./types').MacroDryRunOutputFile[] = [];

  let finalPageCount = initialPageCount;
  let modifiedBytes = false;
  let finalSelectedPages = [...initialSelectedPages];
  let uncertainPageCount = false;

  const resolvePages = (selector: PageSelector, selection: number[]): number[] =>
    resolvePageSelector(selector, {
      pageCount: finalPageCount,
      selectedPages: selection,
      currentPage,
    });

  const blankInsertIndex = (position: InsertPosition): number => {
    if (position.mode === 'start') return 0;
    if (position.mode === 'end') return finalPageCount;
    if (position.mode === 'before') return Math.max(0, Math.min(position.page - 1, finalPageCount));
    if (position.mode === 'after') return Math.max(0, Math.min(position.page, finalPageCount));
    const current = Math.max(1, Math.min(currentPage ?? 1, Math.max(1, finalPageCount)));
    return position.mode === 'before-current'
      ? Math.max(0, Math.min(current - 1, finalPageCount))
      : Math.max(0, Math.min(current, finalPageCount));
  };

  const conditionMatches = (condition: MacroCondition): boolean => {
    switch (condition.type) {
      case 'page_count_gt':
        return finalPageCount > condition.value;
      case 'page_count_lt':
        return finalPageCount < condition.value;
      case 'filename_contains':
        return fileName.includes(condition.value);
      case 'custom_var_equals':
        return templateVars[condition.key] === condition.value;
      default:
        return false;
    }
  };

  // Nested conditional branches observe immediate page and selector effects.
  const simulateSteps = async (
    rawSteps: MacroStep[],
    depth = 0,
    branchSelection?: number[],
    pendingSelections?: number[][],
    _alreadyExpanded = false,
  ): Promise<void> => {
    if (depth > 16) {
      errors.push('Conditional nesting exceeds dry-run safety depth.');
      return;
    }

    for (let i = 0; i < rawSteps.length; i += 1) {
      if(rawSteps[i].enabled===false){logs.push('Disabled step skipped');continue;}
      const step = templateVarEngine.expandRuntimeStep(rawSteps[i], templateVars);
      const op = step.op;
      const selection = branchSelection ?? finalSelectedPages;
      logs.push(`${depth > 0 ? '  '.repeat(depth) : ''}Step ${i + 1}: ${op}`);
      if (uncertainPageCount) {
        errors.push(`${op}: cannot certify subsequent steps after a donor with unknown page count.`);
        continue;
      }

      try {
        if (op === 'insert_blank_page') {
          const count = Math.max(1, Math.floor(step.count ?? 1));
          let nextSelection = [...selection];
          for (let index = 0; index < count; index += 1) {
            const insertedAt = blankInsertIndex(step.position);
            nextSelection = nextSelection.map((page) => (
              page > insertedAt ? page + 1 : page
            ));
            if (currentPage > insertedAt) currentPage += 1;
            finalPageCount += 1;
          }
          if (pendingSelections) pendingSelections.push(nextSelection);
          else finalSelectedPages = nextSelection;
          modifiedBytes = true;
        } else if (op === 'duplicate_pages') {
          const pages = resolvePages(step.selector, selection);
          const originalCount = finalPageCount;
          finalPageCount += pages.length;
          modifiedBytes ||= pages.length > 0;
          currentPage = remapCurrentAfterDuplication(currentPage, pages, originalCount);
          const nextSelection = remapSelectionAfterDuplication(selection, pages, originalCount);
          if (pendingSelections) pendingSelections.push(nextSelection);
          else finalSelectedPages = nextSelection;
        } else if (op === 'remove_pages' || op === 'split_pages') {
          if (uncertainPageCount) {
            errors.push(`${op}: cannot verify selected pages after a donor with unknown page count.`);
            continue;
          }
          const pages = resolvePages(step.selector, selection);
          if (pages.length > 0) {
            const resultingCount = finalPageCount - pages.length;
            if (resultingCount < 1 && op==='split_pages') {
              publishOutput(step,pages.length);
              outputFiles.push({name:step.outputName?.trim()||`split-${fileName}`,reason:op,pageCount:pages.length});
              warnings.push('All pages extracted; working PDF retained.');continue;
            }
            if (resultingCount < 1) {
              // PdfEditAdapter.removePages fails closed if no pages remain.
              // Reject both remove_pages and split_pages before execution.
              errors.push(`${op}: Cannot remove all pages from the document.`);
              logs.push(`  → ERROR: ${op}: Cannot remove all pages from the document.`);
              return;
            }
            const originalCount = finalPageCount;
            finalPageCount = resultingCount;
            modifiedBytes = true;
            currentPage = remapCurrentAfterRemoval(currentPage, pages, originalCount);
            const nextSelection = op === 'split_pages'
              ? []
              : remapSelectionAfterRemoval(selection, pages, finalPageCount + pages.length);
            if (pendingSelections) pendingSelections.push(nextSelection);
            else finalSelectedPages = nextSelection;
            if (op === 'split_pages') {
              publishOutput(step,pages.length);
              outputFiles.push({
                name: step.outputName?.trim() || `split-${fileName}`,
                reason: op,
                pageCount: pages.length,
              });
            }
          }
        } else if (op === 'select_pages') {
          const pages = resolvePages(step.selector, selection);
          if (pendingSelections) pendingSelections.push(pages);
          else finalSelectedPages = pages;
        } else if (op === 'insert_pdf' || op === 'merge_files') {
          if (ctx.donorFiles === undefined) {
            uncertainPageCount = true;
            warnings.push(op + ': donor page count is unknown; final page count is only an estimate.');
            finalPageCount += 1;
            modifiedBytes = true;
          } else {
            const ids = op === 'merge_files' ? step.donorFileIds : [step.donorFileId];
            let added = 0;
            for (const id of ids) {
              const count = await donorPageCount(id);
              if (!count) { warnings.push(op + ': unavailable source ' + id); continue; }
              const range = op === 'merge_files' ? step.donorPageRanges?.[id] : step.donorPageRange;
              const parsed = parsePageRangeString(range ?? 'all', count);
              if (!parsed.valid || !parsed.pageIndices) { warnings.push(op + ': ' + id + ': ' + parsed.error); continue; }
              added += parsed.pageIndices.length;
            }
            const at = op === 'merge_files' ? finalPageCount : Math.max(0, Math.min(step.atIndex, finalPageCount));
            const nextSelection = selection.map(page => page > at ? page + added : page);
            if (currentPage > at) currentPage += added;
            if (pendingSelections) pendingSelections.push(nextSelection);
            else finalSelectedPages = nextSelection;
            finalPageCount += added;
            modifiedBytes ||= added > 0;
          }
        } else if (op === 'extract_pages') {
          const pages = resolvePages(step.selector, selection);
          if (pages.length > 0) {
            publishOutput(step,pages.length);
            outputFiles.push({
              name: step.outputName?.trim() || `extracted-${fileName}`,
              reason: op,
              pageCount: pages.length,
            });
          }
        } else if (op === 'add_content_page' || op === 'add_image_header_page') {
          const insertAt = blankInsertIndex(step.position);
          const nextSelection = selection.map((page) => page > insertAt ? page + 1 : page);
          if (currentPage > insertAt) currentPage += 1;
          finalPageCount += 1;
          if (pendingSelections) pendingSelections.push(nextSelection);
          else finalSelectedPages = nextSelection;
          modifiedBytes = true;
        } else if (op === 'conditional') {
          if (
            uncertainPageCount
            && (step.condition.type === 'page_count_gt' || step.condition.type === 'page_count_lt')
          ) {
            errors.push('Conditional page-count branch cannot be predicted after an unknown donor page count.');
            continue;
          }
          const matched = conditionMatches(step.condition);
          const selectedBranch = matched ? step.then : step.else ?? [];
          logs.push(`  → conditional: ${matched ? 'then' : 'else'} branch (${selectedBranch.length} step(s))`);
          // Nested execution now commits selector/current-page effects between
          // substeps; apply the same semantics during preflight.
          await simulateSteps(selectedBranch, depth + 1, undefined, undefined, true);
        } else if (op === 'apply_template_vars') {
          Object.assign(templateVars, step.vars);
        } else if (op === 'replace_page') {
          if(ctx.donorFiles===undefined){modifiedBytes=true;warnings.push('replace_page: donor page count is unknown.');}
          else{const count=await donorPageCount(step.donorFileId);if(!count||step.donorPage<1||step.donorPage>count)warnings.push('replace_page: donor page unavailable.');else if(step.targetPage>=1&&step.targetPage<=finalPageCount)modifiedBytes=true;else warnings.push('replace_page: target page unavailable.');}
        } else if (op === 'reorder_pages') {
          if (step.order.length !== finalPageCount) {
            errors.push(`reorder_pages: expected ${finalPageCount} page indices, received ${step.order.length}.`);
          } else {
            modifiedBytes = true;
            currentPage = remapCurrentAfterReorder(currentPage, step.order);
            const nextSelection = remapSelectionAfterReorder(selection, step.order);
            if (pendingSelections) pendingSelections.push(nextSelection);
            else finalSelectedPages = nextSelection;
          }
        } else if (
          op === 'rotate_pages' || op === 'draw_text_on_pages'
          || op === 'header_footer_text' || op === 'inject_rich_text'
          || op === 'insert_image' || op === 'adjust_image'
          || op === 'draw_redaction_box' || op === 'place_rich_textbox' || op === 'replace_annotation_properties'
          || op === 'place_professional_callout' || op === 'place_isonote_batch' || op === 'place_table'
        ) {
          modifiedBytes = true;
        } else {
          warnings.push(`Unknown step op: ${op} (step ${i + 1}) — skipped in dry-run`);
        }

        logs.push(`  → page count: ${finalPageCount}`);
      } catch (error) {
        errors.push(`Step ${i + 1} (${op}): ${String(error)}`);
        logs.push(`  → ERROR: ${String(error)}`);
      }
    }
  };

  await simulateSteps(recipe.steps ?? []);

  const diff: MacroDryRunDiff = {
    initialPageCount,
    finalPageCount,
    modifiedBytes,
    selectedPagesBefore: initialSelectedPages,
    selectedPagesAfter: finalSelectedPages,
    currentPageBefore: initialCurrentPage,
    currentPageAfter: currentPage,
    outputFiles,
    annotationChanges: { added: 0, updated: 0, deleted: 0 },
    // Rich text, tables and callouts are committed into PDF bytes, not Writer state.
    writerChanges: { added: 0, updated: 0, deleted: 0 },
    warnings,
    logs,
  };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    diff,
  };
}
