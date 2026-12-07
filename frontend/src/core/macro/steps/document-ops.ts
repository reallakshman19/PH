import {workflowPdfEdit} from '../workers/workflowPdfExecution';
import { workflowResourceLabel } from '../resources/workflowAssets';
import {prepareWorkflowDonor,donorWriterEffectAsync,type PreparedWorkflowDonor} from '../resources/editableDonor';
import { throwIfAborted } from '@/core/cancellation/operationCancellation';
import type { PdfEditOperationOptions } from '../../../adapters/pdf-edit/PdfEditAdapter';
import { macroRegistry } from '../registry';
import type {
  MacroMutableState,
  SideEffect,
  StepResult,
} from '../registry';
import type {
  MacroExecutionContext,
  MacroStep,
} from '../types';
import {
  buildContentPagePdf,
  buildImageHeaderPagePdf,
} from '../layout/LayoutEngine';

function operationArgs(
  signal: AbortSignal | undefined,
): [] | [PdfEditOperationOptions] {
  return signal ? [{ signal }] : [];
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

function skipped(message: string): StepResult {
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

function failure(err: unknown): StepResult {
  return {
    status: 'error',
    message: err instanceof Error ? err.message : String(err),
    sideEffects: [],
  };
}

function bytesEffect(bytes: Uint8Array): SideEffect {
  return {
    type: 'bytes_updated',
    bytes,
  };
}

function pageCountEffect(newCount: number): SideEffect {
  return {
    type: 'page_count_changed',
    newCount,
  };
}

function insertionNavigationEffects(
  state: MacroMutableState,
  insertedAt: number,
  addedCount: number,
  fallbackCurrent: number | undefined,
): SideEffect[] {
  if (addedCount < 0 || !Number.isInteger(addedCount)) {
    throw new Error('Inserted PDF has inconsistent page count.');
  }
  if (addedCount === 0) return [];
  const current = state.currentPage ?? fallbackCurrent ?? 1;
  return [
    {
      type: 'selection_changed',
      selectedPages: state.selectedPages.map((page) =>
        page > insertedAt ? page + addedCount : page),
    },
    {
      type: 'current_page_changed',
      currentPage: current > insertedAt ? current + addedCount : current,
    },
  ];
}

function resolveInsertIndexForPosition(
  position: Extract<MacroStep, { op: 'add_content_page' }>['position'],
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

type MergeFilesStep = Extract<MacroStep, { op: 'merge_files' }>;

async function executeMergeFiles(
  step: MergeFilesStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    let updatedBytes = state.workingBytes;
    let merged = 0;
    const selectedDonors: (PreparedWorkflowDonor&{id:string})[] = [];
    const writerEffects:SideEffect[]=[];
    const warnings: string[] = [];
    for (const id of step.donorFileIds) {
      throwIfAborted(ctx.options?.abortSignal, 'merge donor');
      try {
        const donor = ctx.donorFiles?.[id];
        if (!donor) throw new Error('Select the source PDF');
        const selected = await prepareWorkflowDonor(donor,step.donorPageRanges?.[id],ctx);
        warnings.push(...selected.warnings.map(message=>workflowResourceLabel(id)+': '+message));
        selectedDonors.push({id,...selected});
      } catch (error) {
        throwIfAborted(ctx.options?.abortSignal, 'merge donor');
        warnings.push(workflowResourceLabel(id) + ': ' + (error instanceof Error ? error.message : String(error)));
      }
    }
    if (selectedDonors.length) {
      try {
        updatedBytes = await workflowPdfEdit(ctx).merge(state.workingBytes, selectedDonors.map(item => item.bytes), ...operationArgs(ctx.options?.abortSignal));
        merged = selectedDonors.length;
        if(selectedDonors.some(d=>d.elements.length||d.project||d.recoveryBytes)){
          let offset=state.pageCount;
          for(const donor of selectedDonors){writerEffects.push(...await donorWriterEffectAsync(donor,offset,ctx));offset+=donor.pageCount??await workflowPdfEdit(ctx).countPages(donor.bytes,...operationArgs(ctx.options?.abortSignal));}
        }
      } catch {
        throwIfAborted(ctx.options?.abortSignal, 'merge donors');
        updatedBytes=state.workingBytes;merged=0;writerEffects.length=0;
        let offset=state.pageCount;
        // Isolate a malformed donor only when the efficient bulk path fails.
        for (const donor of selectedDonors) {
          try {
            const next=await workflowPdfEdit(ctx).merge(updatedBytes,[donor.bytes],...operationArgs(ctx.options?.abortSignal));
            if(selectedDonors.some(item=>item.elements.length||item.project||item.recoveryBytes)){
              const count=await workflowPdfEdit(ctx).countPages(next,...operationArgs(ctx.options?.abortSignal));
              writerEffects.push(...await donorWriterEffectAsync(donor,offset,ctx));offset=count;
            }
            updatedBytes=next;merged++;
          } catch (error) {
            throwIfAborted(ctx.options?.abortSignal, 'merge donor');
            warnings.push(workflowResourceLabel(donor.id) + ': ' + (error instanceof Error ? error.message : String(error)));
          }
        }
      }
    }
    if (!merged) return skipped('Skipped merge_files: no donor PDFs merged. ' + warnings.join('; '));
    const newPageCount = await workflowPdfEdit(ctx).countPages(updatedBytes, ...operationArgs(ctx.options?.abortSignal));
    const result = success('Merged ' + merged + ' donor PDF(s).' + (warnings.length ? ' Warnings: ' + warnings.join('; ') : ''), [
      bytesEffect(updatedBytes), pageCountEffect(newPageCount),...writerEffects,
    ]);
    return warnings.length ? { ...result, status: 'warning', structuralIncomplete:merged!==step.donorFileIds.length } : result;
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('merge_files', executeMergeFiles);

type InsertPdfStep = Extract<MacroStep, { op: 'insert_pdf' }>;

async function executeInsertPdf(
  step: InsertPdfStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const donorBytes = ctx.donorFiles?.[step.donorFileId];

    if (!donorBytes) {
      return skipped('Insert PDF skipped: select source PDF ' + workflowResourceLabel(step.donorFileId));
    }

    let selected: PreparedWorkflowDonor;
    try {
      selected = await prepareWorkflowDonor(donorBytes,step.donorPageRange,ctx);
    } catch (error) {
      throwIfAborted(ctx.options?.abortSignal, 'insert donor');
      return skipped('Insert PDF skipped: ' + (error instanceof Error ? error.message : String(error)));
    }
    const updatedBytes = await workflowPdfEdit(ctx).insertAt(
      state.workingBytes,
      selected.bytes,
      step.atIndex,
      ...operationArgs(ctx.options?.abortSignal),
    );

    const newPageCount = await workflowPdfEdit(ctx).countPages(updatedBytes, ...operationArgs(ctx.options?.abortSignal));

    const result=success(
      `Inserted PDF at index ${step.atIndex} from donor file "${step.donorFileId}".`+(selected.warnings.length?' '+selected.warnings.join(' '):''),
      [
        bytesEffect(updatedBytes),
        pageCountEffect(newPageCount),
        ...await donorWriterEffectAsync(selected,Math.max(0,Math.min(step.atIndex,state.pageCount)),ctx),
        ...insertionNavigationEffects(
          state,
          Math.max(0, Math.min(step.atIndex, state.pageCount)),
          newPageCount - state.pageCount,
          ctx.currentPage,
        ),
      ],
    );
    return selected.warnings.length?{...result,status:'warning'}:result;
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('insert_pdf', executeInsertPdf);

type AddContentPageStep = Extract<MacroStep, { op: 'add_content_page' }>;

async function executeAddContentPage(
  step: AddContentPageStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const pagePdf = await buildContentPagePdf({
      size: step.size,
      background: step.background,
      blocks: step.blocks,
    });

    const insertIndex = resolveInsertIndexForPosition(
      step.position,
      state.pageCount,
      state.currentPage ?? ctx.currentPage,
    );
    const updatedBytes = await workflowPdfEdit(ctx).insertAt(
      state.workingBytes,
      pagePdf,
      insertIndex,
      ...operationArgs(ctx.options?.abortSignal),
    );

    const newPageCount = await workflowPdfEdit(ctx).countPages(updatedBytes, ...operationArgs(ctx.options?.abortSignal));

    return success(
      `Added content page at index ${insertIndex}.`,
      [
        bytesEffect(updatedBytes),
        pageCountEffect(newPageCount),
        ...insertionNavigationEffects(
          state, insertIndex, newPageCount - state.pageCount, ctx.currentPage,
        ),
      ],
    );
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('add_content_page', executeAddContentPage);

type AddImageHeaderPageStep = Extract<MacroStep, { op: 'add_image_header_page' }>;

async function executeAddImageHeaderPage(
  step: AddImageHeaderPageStep,
  ctx: MacroExecutionContext,
  state: MacroMutableState,
): Promise<StepResult> {
  try {
    const imageBytes = step.donorFileId ? ctx.donorFiles?.[step.donorFileId] : undefined;
    if (step.donorFileId && !imageBytes) return skipped('Image header page skipped: select the header image.');
    const pagePdf = await buildImageHeaderPagePdf({
      size: step.size,
      imageSrc: step.imageSrc,
      imageBytes,
      headerHeight: step.headerHeight,
      title: step.title,
      subtitle: step.subtitle,
      bodyMarkdown: step.bodyMarkdown,
    });

    const insertIndex = resolveInsertIndexForPosition(
      step.position,
      state.pageCount,
      state.currentPage ?? ctx.currentPage,
    );
    const updatedBytes = await workflowPdfEdit(ctx).insertAt(
      state.workingBytes,
      pagePdf,
      insertIndex,
      ...operationArgs(ctx.options?.abortSignal),
    );

    const newPageCount = await workflowPdfEdit(ctx).countPages(updatedBytes, ...operationArgs(ctx.options?.abortSignal));

    return success(
      `Added image header page at index ${insertIndex}.`,
      [
        bytesEffect(updatedBytes),
        pageCountEffect(newPageCount),
        ...insertionNavigationEffects(
          state, insertIndex, newPageCount - state.pageCount, ctx.currentPage,
        ),
      ],
    );
  } catch (err) {
    return failure(err);
  }
}

macroRegistry.register('add_image_header_page', executeAddImageHeaderPage);