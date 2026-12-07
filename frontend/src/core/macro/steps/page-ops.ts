import {partitionWorkflowTable} from '../workflowTablePartition';
import {workflowPdfEdit} from '../workers/workflowPdfExecution';
import {selectWorkflowWriterPagesAsync,materializeWorkflowWriterPdf,workflowFlowCrossesSelection,prepareWorkflowWriterVisibleTransition} from '../workflowWriterState';
import {remapWriterAfterRotate} from '@/core/writer-v2/pageRemapper';
import {rotateWorkflowProject,type WorkflowRotation} from '../workflowProjectRotation';
import {readPdfFlowPageBasis} from '@/core/writer-v2/export/pdfFlowPageBasis';
import {pdfLib} from '@/core/pdf/lazyPdfLib';
import {prepareWorkflowDonor,donorWriterEffectAsync} from '../resources/editableDonor';
import { PdfEditAdapter } from '../../../adapters/pdf-edit/PdfEditAdapter';
import type { PdfEditOperationOptions } from '../../../adapters/pdf-edit/PdfEditAdapter';
import { macroRegistry } from '../registry';
import type {
  MacroMutableState,
  SideEffect,
  StepResult,
} from '../registry';
import type {
  InsertPosition,
  MacroExecutionContext,
  MacroStep,
  PageSelector,
} from '../types';

export interface PageSelectionState {
  pageCount: number;
  selectedPages: number[];
  currentPage?: number;
}

function operationArgs(
  signal: AbortSignal | undefined,
): [] | [PdfEditOperationOptions] {
  return signal ? [{ signal }] : [];
}

export function resolvePageSelector(
  selector: PageSelector,
  state: PageSelectionState,
): number[] {
  const pageCount = Math.max(0, Math.floor(state.pageCount));

  if (pageCount <= 0) return [];

  if (selector.mode === 'all') {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }

  if (selector.mode === 'odd') {
    return Array.from({ length: pageCount }, (_, index) => index + 1)
      .filter((page) => page % 2 === 1);
  }

  if (selector.mode === 'even') {
    return Array.from({ length: pageCount }, (_, index) => index + 1)
      .filter((page) => page % 2 === 0);
  }

  if (selector.mode === 'current') {
    return [clampPage(state.currentPage ?? 1, pageCount)];
  }

  if (selector.mode === 'selected') {
    const selected = sanitizeOneBasedPages(state.selectedPages, pageCount);

    return selected.length > 0
      ? selected
      : [clampPage(state.currentPage ?? 1, pageCount)];
  }

  if (selector.mode === 'list') {
    return sanitizeOneBasedPages(selector.pages, pageCount);
  }

  if (selector.mode === 'range') {
    const from = clampPage(Math.min(selector.from, selector.to), pageCount);
    const to = clampPage(Math.max(selector.from, selector.to), pageCount);

    if (to < from) return [];

    return Array.from(
      { length: to - from + 1 },
      (_, index) => from + index,
    );
  }

  return [];
}

/**
 * Compatibility alias for older code/tests.
 */
export const resolveSelector = resolvePageSelector;

export function toZeroBasedPageIndices(oneBasedPages: number[]): number[] {
  return oneBasedPages.map((page) => page - 1);
}

function sanitizeOneBasedPages(
  pages: number[],
  pageCount: number,
): number[] {
  return Array.from(
    new Set(
      pages
        .filter((page) => Number.isInteger(page))
        .filter((page) => page >= 1 && page <= pageCount),
    ),
  ).sort((a, b) => a - b);
}

function clampPage(
  page: number,
  pageCount: number,
): number {
  if (!Number.isInteger(page)) return 1;
  return Math.max(1, Math.min(page, pageCount));
}

/**
 * One-based selectors must follow the original source pages after structural
 * operations. A preserved numeric index is not stable page identity.
 * Explicit selection is required to target newly created copies.
 */
export function remapSelectionAfterRemoval(
  selectedPages: readonly number[],
  removedPages: readonly number[],
  originalCount: number,
): number[] {
  const removed = sanitizeOneBasedPages([...removedPages], originalCount);
  const removedSet = new Set(removed);
  return sanitizeOneBasedPages([...selectedPages], originalCount)
    .filter((page) => !removedSet.has(page))
    .map((page) => page - removed.filter((removedPage) => removedPage < page).length);
}

export function remapSelectionAfterDuplication(
  selectedPages: readonly number[],
  duplicatedPages: readonly number[],
  originalCount: number,
): number[] {
  const duplicated = sanitizeOneBasedPages([...duplicatedPages], originalCount);
  return sanitizeOneBasedPages([...selectedPages], originalCount)
    .map((page) => page + duplicated.filter((duplicate) => duplicate < page).length);
}

export function remapSelectionAfterReorder(
  selectedPages: readonly number[],
  oneBasedOrder: readonly number[],
): number[] {
  const indexByOriginalPage = new Map(
    oneBasedOrder.map((oldPage, index) => [oldPage, index + 1]),
  );
  return sanitizeOneBasedPages([...selectedPages], oneBasedOrder.length)
    .flatMap((page) => {
      const current = indexByOriginalPage.get(page);
      return current === undefined ? [] : [current];
    })
    .sort((a, b) => a - b);
}

/**
 * Track the original current source page, not its old physical index.
 * When the current source is deleted, select the next surviving source (or
 * the preceding source if it was the last). The empty-document case is
 * rejected by the PDF adapter and never reaches this mapping.
 */
export function remapCurrentAfterRemoval(
  currentPage: number,
  removedPages: readonly number[],
  originalCount: number,
): number {
  const removed = new Set(sanitizeOneBasedPages([...removedPages], originalCount));
  const surviving = Array.from({ length: originalCount }, (_, index) => index + 1)
    .filter((page) => !removed.has(page));
  if (surviving.length === 0) return 1;
  const source = clampPage(currentPage, originalCount);
  const retained = surviving.includes(source)
    ? source
    : surviving.find((page) => page > source) ?? surviving[surviving.length - 1];
  return surviving.indexOf(retained) + 1;
}

export function remapCurrentAfterDuplication(
  currentPage: number,
  duplicatedPages: readonly number[],
  originalCount: number,
): number {
  return remapSelectionAfterDuplication(
    [clampPage(currentPage, originalCount)],
    duplicatedPages,
    originalCount,
  )[0];
}

export function remapCurrentAfterReorder(
  currentPage: number,
  oneBasedOrder: readonly number[],
): number {
  return remapSelectionAfterReorder([currentPage], oneBasedOrder)[0] ?? 1;
}

function getSelectionState(
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): PageSelectionState {
  return {
    pageCount: state.pageCount,
    selectedPages: state.selectedPages,
    currentPage: state.currentPage ?? ctx.currentPage,
  };
}

function success(
  message: string,
  sideEffects: SideEffect[],
): StepResult {
  return {
    status: 'success',
    message,
    sideEffects: [
      ...sideEffects,
      {
        type: 'log',
        message,
      },
    ],
  };
}

function warning(
  message: string,
): StepResult {
  return {
    status: 'warning',
    message,
    sideEffects: [
      {
        type: 'log',
        message,
      },
    ],
  };
}

function failure(
  err: unknown,
): StepResult {
  return {
    status: 'error',
    message: err instanceof Error ? err.message : String(err),
    sideEffects: [],
  };
}

function pageCountEffect(
  newCount: number,
): SideEffect {
  return {
    type: 'page_count_changed',
    newCount,
  };
}

function bytesEffect(
  bytes: Uint8Array,
): SideEffect {
  return {
    type: 'bytes_updated',
    bytes,
  };
}

function selectionEffect(
  selectedPages: number[],
): SideEffect {
  return {
    type: 'selection_changed',
    selectedPages,
  };
}

function currentPageEffect(currentPage: number): SideEffect {
  return { type: 'current_page_changed', currentPage };
}

function outputFileEffect(
  name: string,
  bytes: Uint8Array,
): SideEffect {
  return {
    type: 'output_file',
    name,
    bytes,
  };
}

export function resolveInsertIndex(
  position: InsertPosition,
  pageCount: number,
  currentPage: number | undefined,
): number {
  if (position.mode === 'start') return 0;
  if (position.mode === 'end') return pageCount;
  if (position.mode === 'before') return Math.max(0, Math.min(position.page - 1, pageCount));
  if (position.mode === 'after') return Math.max(0, Math.min(position.page, pageCount));

  const current = Math.max(
    1,
    Math.min(currentPage ?? 1, Math.max(1, pageCount)),
  );
  if (position.mode === 'before-current') {
    return Math.max(0, Math.min(current - 1, pageCount));
  }
  if (position.mode === 'after-current') {
    return Math.max(0, Math.min(current, pageCount));
  }

  return pageCount;
}

function resolveBlankPageSize(
  size: Extract<MacroStep, { op: 'insert_blank_page' }>['size'],
  currentBytes: Uint8Array,
  state: MacroMutableState,
  position: InsertPosition,
  currentPage: number | undefined,
  signal?: AbortSignal,
): Promise<{ width: number; height: number }> | { width: number; height: number } {
  if (typeof size === 'object') {
    return {
      width: Math.max(1, size.width),
      height: Math.max(1, size.height),
    };
  }

  if (size === 'a4') {
    return {
      width: 595,
      height: 842,
    };
  }

  if (size === 'letter') {
    return {
      width: 612,
      height: 792,
    };
  }

  const referencePage =
    position.mode === 'before' || position.mode === 'after'
      ? Math.max(0, Math.min(position.page - 1, state.pageCount - 1))
      : position.mode === 'before-current' || position.mode === 'after-current'
        ? Math.max(
            0,
            Math.min((currentPage ?? 1) - 1, state.pageCount - 1),
          )
        : 0;

  return PdfEditAdapter.getPageSize(currentBytes, referencePage, ...operationArgs(signal));
}

type SelectPagesStep = Extract<MacroStep, { op: 'select_pages' }>;

async function executeSelectPages(
  step: SelectPagesStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const pages = resolvePageSelector(step.selector, getSelectionState(ctx, state));

    return success(
      `Selected ${pages.length} page(s)`,
      [
        selectionEffect(pages),
      ],
    );
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('select_pages', executeSelectPages);

type RotatePagesStep = Extract<MacroStep, { op: 'rotate_pages' }>;

async function executeRotatePages(
  step: RotatePagesStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const pages = resolvePageSelector(step.selector, getSelectionState(ctx, state));

    if (pages.length === 0) {
      return warning('No pages matched rotate_pages selector.');
    }

    let nextWriter=state.writerState;
    const rotateWriter=!!nextWriter?.elements.length&&(!ctx.options?.__detachedWriterPublication||nextWriter.elements.some(element=>element.pdfFlowBasis||element.pdfFlowSlots?.length));
    const captureBasis=rotateWriter||!!nextWriter?.project;
    const updatedBytes = await workflowPdfEdit(ctx).rotatePages(
      state.workingBytes,toZeroBasedPageIndices(pages),step.degrees,ctx.options?.abortSignal?{signal:ctx.options.abortSignal}:undefined,captureBasis,
    );
    if(nextWriter&&captureBasis){
      let rotations:WorkflowRotation[]|undefined=ctx.options?.__pdfMutation?.readRotationBases(updatedBytes);
      if(!rotations){
        // Legacy compatibility only; worker mode obtains the same metrics from
        // the already parsed source revision without a second PDF load.
        const lib=await pdfLib(),source=await lib.PDFDocument.load(state.workingBytes,{updateMetadata:false});
        rotations=await Promise.all(toZeroBasedPageIndices(pages).map(async pageIndex=>{
          const basis=await readPdfFlowPageBasis(source.getPage(pageIndex));
          return {pageIndex,angle:step.degrees,width:basis.width,height:basis.height};
        }));
      }
      const elements=rotateWriter?(ctx.options?.__detachedWriterPublication?nextWriter.elements.map(element=>element.pdfFlowBasis||element.pdfFlowSlots?.length?remapWriterAfterRotate([element],rotations!)[0]:element):remapWriterAfterRotate(nextWriter.elements,rotations)):nextWriter.elements;
      const project=nextWriter.project?(ctx.options?.__dependencies?await ctx.options.__dependencies.rotate(nextWriter.project,rotations,ctx.options.abortSignal):rotateWorkflowProject(nextWriter.project,rotations)):undefined;
      nextWriter={...nextWriter,elements,project,fallback:undefined};
    }
    state.writerState=nextWriter;
    return success(
      `Rotated ${pages.length} page(s) by ${step.degrees}°`,
      [
        bytesEffect(updatedBytes),
      ],
    );
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('rotate_pages', executeRotatePages);

type ExtractPagesStep = Extract<MacroStep, { op: 'extract_pages' }>;

async function executeExtractPages(
  step: ExtractPagesStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const pages = resolvePageSelector(step.selector, getSelectionState(ctx, state));

    if (pages.length === 0) {
      return warning('No pages matched extract_pages selector.');
    }

    const outputName = step.outputName?.trim() || `extracted-${ctx.fileName}`;
    let sourceWriter=state.writerState;
    if(sourceWriter&&workflowFlowCrossesSelection(sourceWriter.elements,toZeroBasedPageIndices(pages))){
      let partition:typeof sourceWriter|undefined;
      try{partition=await partitionWorkflowTable(state.workingBytes,sourceWriter,toZeroBasedPageIndices(pages),ctx.options?.abortSignal);}catch(error){if(ctx.options?.abortSignal?.aborted)throw error;}
      if(partition)sourceWriter=partition;
      else {
      if(ctx.options?.editableFallback==='skip')return warning('Partial extraction separates a flowing story; configured recovery retains the editable original.');
      const transition=await prepareWorkflowWriterVisibleTransition(state.workingBytes,sourceWriter);
      const visible=await workflowPdfEdit(ctx).extractPages(transition.visibleBytes,toZeroBasedPageIndices(pages),...operationArgs(ctx.options?.abortSignal));
      return {status:'warning',message:'Partial flow extraction: selected visible pages retained; full editable source retained separately.',sideEffects:[outputFileEffect(outputName,visible),{type:'output_file',name:'Editable-before-extract-'+ctx.fileName,bytes:transition.editableBytes,recoveryCopy:true}]};
      }
    }
    const outputBytes = await workflowPdfEdit(ctx).extractPages(
      state.workingBytes,
      toZeroBasedPageIndices(pages),
      ...operationArgs(ctx.options?.abortSignal),
    );

    const writer=await selectWorkflowWriterPagesAsync(sourceWriter,toZeroBasedPageIndices(pages),state.pageCount,ctx);
    try{
      const output=await materializeWorkflowWriterPdf(outputBytes,writer,ctx.options?.editableFallback);
      const result=success(`Extracted ${pages.length} page(s) to ${outputName}`+(output.warnings.length?' '+output.warnings.join(' '):''),[outputFileEffect(outputName,output.bytes)]);
      return output.warnings.length?{...result,status:'warning'}:result;
    }catch(error){return {status:'warning',message:'Editable extraction unavailable; source objects retained. '+String(error),sideEffects:ctx.options?.editableFallback==='skip'?[]:[outputFileEffect(outputName,outputBytes)]};}
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('extract_pages', executeExtractPages);

type SplitPagesStep = Extract<MacroStep, { op: 'split_pages' }>;

async function executeSplitPages(
  step: SplitPagesStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const pages = resolvePageSelector(step.selector, getSelectionState(ctx, state));

    if (pages.length === 0) {
      return warning('No pages matched split_pages selector.');
    }

    const outputName = step.outputName?.trim() || `split-${ctx.fileName}`;
    const zeroBasedPages = toZeroBasedPageIndices(pages);

    const extractedBytes = await workflowPdfEdit(ctx).extractPages(
      state.workingBytes,
      zeroBasedPages,
      ...operationArgs(ctx.options?.abortSignal),
    );

    const writer=await selectWorkflowWriterPagesAsync(ctx.options?.__flowPartition?.selected??state.writerState,zeroBasedPages,state.pageCount,ctx);
    let published:Awaited<ReturnType<typeof materializeWorkflowWriterPdf>>;
    try{published=await materializeWorkflowWriterPdf(extractedBytes,writer,ctx.options?.editableFallback);}
    catch(error){return {status:'warning',message:'Editable split output unavailable; source pages and objects retained. '+String(error),sideEffects:ctx.options?.editableFallback==='skip'?[]:[outputFileEffect(outputName,extractedBytes)],structuralIncomplete:true};}
    if(pages.length===state.pageCount) {
      return {status:'warning',message:'All pages extracted; working PDF retained because a PDF cannot have zero pages. '+published.warnings.join(' '),sideEffects:[outputFileEffect(outputName,published.bytes)]};
    }
    const updatedBytes = await workflowPdfEdit(ctx).removePages(
      state.workingBytes,
      zeroBasedPages,
      ...operationArgs(ctx.options?.abortSignal),
    );

    const newPageCount = await workflowPdfEdit(ctx).countPages(updatedBytes, ...operationArgs(ctx.options?.abortSignal));

    const splitResult=success(
      `Split ${pages.length} page(s) to ${outputName}`+(published.warnings.length?' '+published.warnings.join(' '):''),
      [
        outputFileEffect(outputName, published.bytes),
        bytesEffect(updatedBytes),
        pageCountEffect(newPageCount),
        selectionEffect([]),
        currentPageEffect(remapCurrentAfterRemoval(
          state.currentPage ?? ctx.currentPage ?? 1,
          pages,
          state.pageCount,
        )),
      ],
    );
    return published.warnings.length?{...splitResult,status:'warning'}:splitResult;
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('split_pages', executeSplitPages);

type DuplicatePagesStep = Extract<MacroStep, { op: 'duplicate_pages' }>;

async function executeDuplicatePages(
  step: DuplicatePagesStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const pages = resolvePageSelector(step.selector, getSelectionState(ctx, state));

    if (pages.length === 0) {
      return warning('No pages matched duplicate_pages selector.');
    }

    const updatedBytes = await workflowPdfEdit(ctx).duplicatePages(
      state.workingBytes,
      toZeroBasedPageIndices(pages),
      ...operationArgs(ctx.options?.abortSignal),
    );

    const newPageCount = await workflowPdfEdit(ctx).countPages(updatedBytes, ...operationArgs(ctx.options?.abortSignal));
    const selectedPages = remapSelectionAfterDuplication(
      state.selectedPages,
      pages,
      state.pageCount,
    );

    return success(
      `Duplicated ${pages.length} page(s)`,
      [
        bytesEffect(updatedBytes),
        pageCountEffect(newPageCount),
        selectionEffect(selectedPages),
        currentPageEffect(remapCurrentAfterDuplication(
          state.currentPage ?? ctx.currentPage ?? 1,
          pages,
          state.pageCount,
        )),
      ],
    );
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('duplicate_pages', executeDuplicatePages);

type RemovePagesStep = Extract<MacroStep, { op: 'remove_pages' }>;

async function executeRemovePages(
  step: RemovePagesStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const pages = resolvePageSelector(step.selector, getSelectionState(ctx, state));

    if (pages.length === 0) {
      return warning('No pages matched remove_pages selector.');
    }
    if(pages.length===state.pageCount)return {status:'error',message:'Cannot remove all pages. Original PDF retained; unrelated workflow steps may continue.',sideEffects:[]};

    const updatedBytes = await workflowPdfEdit(ctx).removePages(
      state.workingBytes,
      toZeroBasedPageIndices(pages),
      ...operationArgs(ctx.options?.abortSignal),
    );

    const newPageCount = await workflowPdfEdit(ctx).countPages(updatedBytes, ...operationArgs(ctx.options?.abortSignal));
    const selectedPages = remapSelectionAfterRemoval(
      state.selectedPages,
      pages,
      state.pageCount,
    );

    return success(
      `Removed ${pages.length} page(s)`,
      [
        bytesEffect(updatedBytes),
        pageCountEffect(newPageCount),
        selectionEffect(selectedPages),
        currentPageEffect(remapCurrentAfterRemoval(
          state.currentPage ?? ctx.currentPage ?? 1,
          pages,
          state.pageCount,
        )),
      ],
    );
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('remove_pages', executeRemovePages);

type InsertBlankPageStep = Extract<MacroStep, { op: 'insert_blank_page' }>;

async function executeInsertBlankPage(
  step: InsertBlankPageStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const count = Math.max(1, Math.floor(step.count ?? 1));
    let currentBytes = state.workingBytes;
    const insertionIndices:number[]=[];
    let currentPageCount = state.pageCount;
    let selectedPages = [...state.selectedPages];
    let currentPage = state.currentPage ?? ctx.currentPage ?? 1;

    const size = await resolveBlankPageSize(
      step.size,
      currentBytes,
      state,
      step.position,
      currentPage,
      ctx.options?.abortSignal,
    );

    for (let index = 0; index < count; index += 1) {
      const insertIndex = resolveInsertIndex(
        step.position,
        currentPageCount,
        currentPage,
      );
      insertionIndices.push(insertIndex);
      // Inserting at zero-based index N shifts every existing page > N.
      selectedPages = selectedPages.map((page) => (
        page > insertIndex ? page + 1 : page
      ));
      if (currentPage > insertIndex) currentPage += 1;
      currentPageCount += 1;
    }

    currentBytes=await workflowPdfEdit(ctx).insertBlankPages(currentBytes,insertionIndices,size,...operationArgs(ctx.options?.abortSignal));
    const newPageCount = await workflowPdfEdit(ctx).countPages(currentBytes, ...operationArgs(ctx.options?.abortSignal));

    return success(
      `Inserted ${count} blank page(s)`,
      [
        bytesEffect(currentBytes),
        pageCountEffect(newPageCount),
        selectionEffect(selectedPages),
        currentPageEffect(currentPage),
      ],
    );
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('insert_blank_page', executeInsertBlankPage);

type ReplacePageStep = Extract<MacroStep, { op: 'replace_page' }>;

async function executeReplacePage(
  step: ReplacePageStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const donorBytes = ctx.donorFiles?.[step.donorFileId];

    if (!donorBytes) {
      return {
        status: 'warning',
        message: `Replace page skipped: source PDF "${step.donorFileId}" was not selected.`,
        sideEffects: [],
      };
    }

    // Detached and live Writer-aware runs share the donor extraction path.
    // In PDF-only mode preserve the original visible donor bytes.
    const donor=ctx.options?.__terminalWriterTable&&ctx.options.__writerFingerprint?await prepareWorkflowDonor(donorBytes,String(step.donorPage),ctx):undefined;
    const updatedBytes = await workflowPdfEdit(ctx).replacePage(
      state.workingBytes,
      step.targetPage - 1,
      donor?.bytes??donorBytes,
      donor?0:step.donorPage - 1,
      ...operationArgs(ctx.options?.abortSignal),
    );

    const result=success(
      `Replaced page ${step.targetPage} with donor page ${step.donorPage}`+(donor?.warnings.length?' '+donor.warnings.join(' '):''),
      [
        bytesEffect(updatedBytes),...(donor?await donorWriterEffectAsync(donor,step.targetPage-1,ctx):[]),
      ],
    );
    return donor?.warnings.length?{...result,status:'warning'}:result;
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('replace_page', executeReplacePage);

type ReorderPagesStep = Extract<MacroStep, { op: 'reorder_pages' }>;

async function executeReorderPages(
  step: ReorderPagesStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    if (step.order.length !== state.pageCount) {
      return {
        status: 'error',
        message:
          `Skipped reorder_pages: order length ${step.order.length} ` +
          `does not match page count ${state.pageCount}.`,
        sideEffects: [],
      };
    }

    const zeroBasedOrder = step.order.map((page) => page - 1);
    const updatedBytes = await workflowPdfEdit(ctx).reorderPages(
      state.workingBytes,
      zeroBasedOrder,
      ...operationArgs(ctx.options?.abortSignal),
    );

    const selectedPages = remapSelectionAfterReorder(
      state.selectedPages,
      step.order,
    );

    return success(
      'Reordered pages',
      [
        bytesEffect(updatedBytes),
        selectionEffect(selectedPages),
        currentPageEffect(remapCurrentAfterReorder(
          state.currentPage ?? ctx.currentPage ?? 1,
          step.order,
        )),
      ],
    );
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('reorder_pages', executeReorderPages);