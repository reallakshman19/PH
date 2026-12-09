import { documentBus } from '../events/bus';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { pdfLibMutationEngine } from '@/adapters/pdf-mutation/PdfLibMutationEngine';
import type {
  PdfMutationCommitResult,
  PdfMutationSession,
} from '@/core/pdf-mutation/types';
import {
  consumeAdmittedDonorPdfs,
  inspectAdmittedDonorPdfs,
  isDonorAdmissionBoundaryError,
  DonorAdmissionBoundaryError,
  type AdmittedDonorPdf,
  type ResolvedAdmittedDonorPdf,
} from '@/core/admission/donorPdf';
import {
  isOperationCancelledError,
  throwIfAborted,
} from '@/core/cancellation/operationCancellation';
import {
  ExistingTextReplacementError,
} from '@/core/existing-text/replacementError';
import { useSessionStore } from '@/core/session/store';
import {
  assertDocumentMutationOwner, captureDocumentMutationOwner,
  StaleDocumentMutationError, type DocumentMutationOwner,
} from '@/core/session/mutationOwner';
import { buildPageGraphFromPdfBytes } from '@/core/pages/pageGraphAdmission';
import { resolveMacroPageOwnership } from '@/core/macro/pageOwnership';
import {
  duplicatePagesInGraph,
  insertPagesIntoGraph,
  removePagesFromGraph,
  rotatePagesInGraph,
} from '@/core/pages/pageGraph';
import {
  createBlankPageNode,
  createDuplicatePageId,
  importedPageNodes,
  movePageGraphBeforeOriginalTarget,
  pageIdsAtIndices,
  reorderPageGraphByOrder,
  replacePageGraphContent,
} from '@/core/pages/structuralPageGraph';
import type { PageGraph, PageNode } from '@/core/pages/types';
import { reanchorPageLabelRangesAfterGraphChange } from '@/core/pages/pageLabels';
import { useAnnotationStore } from '@/core/annotations/store';
import { remapAfterRotate } from '@/core/annotations/pageRemapper';
import { getVerifiedNativeAuthorization } from '@/core/document/nativeSaveAuthorization';
import { materializeCopiedAnnotations } from '@/core/pdf-annotations/materializeCopiedAnnotations';
import {
  duplicateAnnotationsByPageGraph,
  normalizeAnnotationPageAnchors,
  reanchorAnnotationsAfterPageGraphChange,
  rebindAnnotationsByPageNumber,
  removeAnnotationsAnchoredToPageIds,
} from '@/core/annotations/pageAnchor';
import type { PdfAnnotation } from '@/core/annotations/types';
import { useWriterV2Store } from '@/core/writer-v2/writerV2Store';
import type { WriterElementV2 } from '@/core/writer-v2/types';
import { remapWriterAfterRotate } from '@/core/writer-v2/pageRemapper';
import {
  duplicateWriterElementsByPageGraph,
  normalizeWriterPageAnchors,
  reanchorWriterElementsAfterPageGraphChange,
  rebindWriterElementsByPageIndex,
  removeWriterElementsAnchoredToPageIds,
} from '@/core/writer-v2/writerPageAnchor';
import {
  commitDocumentMutation,
  isDocumentMutationTransactionError,
  type DocumentMutationRevisionMetadata,
  type OcrPageMutationPolicy,
} from './transaction/documentTransaction';
import { planPageLabelCommandMutation } from './pageLabelCommand';
import { prepareHeaderFooterTemplateMutation } from '@/core/header-footer/executeMutation';
import { resolveLegacyPageTextTokens } from '@/core/text/legacyPageTextTokens';
import type {
  CommandArtifact,
  CommandErrorCode,
  CommandExecutionInput,
  CommandResult,
  PdfCommand,
} from './types';

type OwnedCommandInput = CommandExecutionInput & { readonly owner: DocumentMutationOwner };

type ResolvedCommandContext = {
  workingBytes: Uint8Array;
  currentPage: number;
  selectedPages: number[];
  fileName: string;
  documentKey: string;
};

function commandError(
  command: PdfCommand,
  code: CommandErrorCode,
  message: string,
  details?: string,
): CommandResult {
  return {
    success: false,
    outcome: 'not_completed',
    commandId: command.id,
    commandType: command.type,
    source: command.source,
    mutated: false,
    message,
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
  };
}

function commandSuccess(
  command: PdfCommand,
  mutated: boolean,
  message: string,
  nextBytes?: Uint8Array,
  nextPageCount?: number,
  artifacts?: CommandArtifact[],
): CommandResult {
  return {
    success: true,
    outcome: 'completed',
    commandId: command.id,
    commandType: command.type,
    source: command.source,
    mutated,
    message,
    ...(nextBytes ? { nextBytes } : {}),
    ...(typeof nextPageCount === 'number' ? { nextPageCount } : {}),
    ...(artifacts && artifacts.length > 0 ? { artifacts } : {}),
  };
}

function resolveContext(input: CommandExecutionInput): ResolvedCommandContext | null {
  const session = useSessionStore.getState();
  const workingBytes = input.workingBytes ?? session.workingBytes;
  if (!workingBytes) return null;

  return {
    workingBytes,
    currentPage: input.context?.currentPage ?? session.viewState.currentPage,
    selectedPages: input.context?.selectedPages ?? session.selectedPages,
    fileName: input.context?.fileName ?? session.fileName ?? 'document.pdf',
    documentKey: input.command.documentKey,
  };
}

import { remapCropAnnotation, remapCropWriter } from '@/core/pages/cropOverlayGeometry';

function commandLabel(command: PdfCommand): string {
  switch (command.type) {
    case 'RESIZE_PAGES':
      return 'Resize paper at original scale';
    case 'CROP_PAGES':
      return command.payload.mode === 'reset' ? 'Reset page crop' : 'Crop pages';
    case 'ROTATE_PAGES':
      return `Rotate ${command.payload.pageIndices.length} page(s)`;
    case 'REORDER_PAGES':
      return 'Reorder page';
    case 'REORDER_PAGES_BY_ORDER':
      return 'Reorder pages';
    case 'EXTRACT_PAGES':
      return `Extract ${command.payload.pageIndices.length} page(s)`;
    case 'SPLIT_PAGES':
      return `Split ${command.payload.pageIndices.length} page(s)`;
    case 'DELETE_PAGES':
      return `Delete ${command.payload.pageIndices.length} page(s)`;
    case 'INSERT_PAGES':
      return 'Insert pages';
    case 'INSERT_BLANK_PAGE':
      return 'Insert blank page';
    case 'REPLACE_PAGE':
      return 'Replace page';
    case 'DUPLICATE_PAGES':
      return `Duplicate ${command.payload.pageIndices.length} page(s)`;
    case 'MERGE_PDF':
      return command.payload.atIndex === undefined
        ? `Merge ${command.payload.donorResourceIds.length} file(s)`
        : `Insert pages from ${command.payload.donorResourceIds.length} file(s)`;
    case 'SET_PAGE_LABELS':
      return command.payload.ranges.length === 0
        ? 'Clear logical page labels'
        : 'Set logical page labels';
    case 'APPLY_HEADER_FOOTER_TEMPLATE':
      return command.payload.template.name?.trim() || 'Apply header/footer template';
    case 'DRAW_TEXT_ON_PAGES':
      return 'Draw text on pages';
    case 'REPLACE_EXISTING_TEXT':
      return 'Replace existing PDF text';
    case 'RECONSTRUCT_EXISTING_TEXT':
      return 'Reconstruct existing PDF text';
    case 'REPLACE_EXISTING_PARAGRAPH':
      return 'Replace existing PDF paragraph';
    case 'BATCH_REPLACE_EXISTING_TEXT':
      return `Batch replace existing text (${command.payload.items.length} items)`;
    case 'EDIT_TABLE_CELL_TEXT':
      return `Edit table cell [R${command.payload.cell.rowIndex + 1}:C${command.payload.cell.columnIndex + 1}]`;
    case 'DELETE_EXISTING_TEXT':
      return `Delete existing text "${command.payload.span.text.slice(0, 24)}"`;
    case 'DRAW_REDACTION_BOX':
      return 'Draw visual mask';
    case 'APPLY_WORKING_COPY':
      return command.payload.reason ?? command.payload.macro?.recipeName ?? 'Apply working copy';
    case 'ANNOTATION_CHANGE':
      return `Annotation change: ${command.payload.action}`;
    case 'WRITER_CHANGE':
      return `Writer change: ${command.payload.action}`;
    default:
      return (command as PdfCommand).type;
  }
}

function commandCreatedAtMs(
  command: PdfCommand,
): number {
  const timestamp =
    Date.parse(command.createdAt);
  if (!Number.isFinite(timestamp)) {
    throw new Error(
      `Command ${command.id} has invalid createdAt timestamp ${command.createdAt}.`,
    );
  }
  return timestamp;
}

function derivedCommandEntityId(
  commandId: string,
  entityKind:
    | 'annotation-duplicate'
    | 'writer-duplicate',
  ordinal: number,
): string {
  return `${commandId}::${entityKind}::${ordinal + 1}`;
}

function sanitizePageIndices(pageIndices: number[], pageCount: number): number[] {
  return Array.from(new Set(pageIndices))
    .filter((index) => index >= 0 && index < pageCount)
    .sort((left, right) => left - right);
}

function outputName(prefix: string, pageIndices: number[], fallback?: string): string {
  if (fallback && fallback.trim().length > 0) return fallback;
  const humanPages = pageIndices.map((index) => index + 1).join('-');
  return `${prefix}-${humanPages}.pdf`;
}

function assertCommandDocumentCurrent(input: CommandExecutionInput): CommandResult | null {
  const session = useSessionStore.getState();
  const activeKey = session.documentKey;
  if ((!activeKey || activeKey === input.command.documentKey)
    && (!input.context?.documentKey || input.context.documentKey === input.command.documentKey)
    && (!input.workingBytes || !session.workingBytes || input.workingBytes === session.workingBytes)) return null;
  return commandError(
    input.command,
    'STALE_DOCUMENT',
    'The active document changed before this command could execute.',
  );
}

function assertDonorCommandCurrent(
  context: ResolvedCommandContext,
  input: CommandExecutionInput,
  operation: string,
): void {
  throwIfAborted(input.signal, operation);
  if (useSessionStore.getState().documentKey !== context.documentKey) {
    throw new DonorAdmissionBoundaryError(
      'The active document changed before the donor command could commit.',
    );
  }
}

function resolveDonor(
  input: CommandExecutionInput,
  resourceId: string,
): AdmittedDonorPdf | null {
  return input.resources?.donors?.[resourceId] ?? null;
}

function resolveDonors(
  input: CommandExecutionInput,
  resourceIds: readonly string[],
): AdmittedDonorPdf[] | null {
  const donors: AdmittedDonorPdf[] = [];
  for (const resourceId of resourceIds) {
    const donor = resolveDonor(input, resourceId);
    if (!donor) return null;
    donors.push(donor);
  }
  return donors;
}

function activePdfOverlayWriterElements(): WriterElementV2[] | null {
  const writer = useWriterV2Store.getState();
  if (writer.documentMeta?.mode === 'blankDocument') return null;
  if (
    writer.documentMeta?.mode === 'pdfOverlay'
    || (!writer.documentMeta && Boolean(useSessionStore.getState().pageGraph))
  ) {
    return writer.elements;
  }
  return null;
}

async function resolveStructuralPageGraph(
  context: ResolvedCommandContext,
  input: OwnedCommandInput,
  pageCount: number,
): Promise<PageGraph<PageNode>> {
  assertDocumentMutationOwner(input.owner);
  const current = useSessionStore.getState().pageGraph;
  if (current && current.pages.length === pageCount) {
    return current;
  }

  const graph = await buildPageGraphFromPdfBytes(
    context.workingBytes,
    context.documentKey,
    input.signal,
  );
  assertDocumentMutationOwner(input.owner);
  return graph;
}

function orderFromGraphs(
  before: PageGraph<PageNode>,
  after: PageGraph<PageNode>,
): number[] {
  const oldIndex = new Map(
    before.pages.map((page, index) => [page.pageId, index] as const),
  );
  return after.pages.map((page) => {
    const index = oldIndex.get(page.pageId);
    if (index === undefined) {
      throw new Error(`PageGraph reorder introduced unknown PageId ${page.pageId}`);
    }
    return index;
  });
}

function pageGraphHasLogicalLabelMetadata(
  graph: PageGraph<PageNode>,
): boolean {
  return Boolean(
    (graph.pageLabelRanges && graph.pageLabelRanges.length > 0)
    || graph.pages.some((page) => page.logicalLabel !== undefined),
  );
}

function reconcilePageLabelsAfterStructuralChange(
  beforeGraph: PageGraph<PageNode>,
  afterGraph: PageGraph<PageNode>,
): PageGraph<PageNode> {
  return reanchorPageLabelRangesAfterGraphChange(
    beforeGraph,
    afterGraph,
  );
}

function applyStructuralPageLabelsToMutationSession(
  beforeGraph: PageGraph<PageNode>,
  afterGraph: PageGraph<PageNode>,
  session: PdfMutationSession,
): void {
  if (!pageGraphHasLogicalLabelMetadata(beforeGraph)) {
    return;
  }

  const plan = planPageLabelCommandMutation(
    afterGraph,
    afterGraph.pageLabelRanges ?? [],
  );
  if (!plan.ok) {
    throw new Error(
      `Unable to reconcile PageLabels after structural mutation: ${plan.errors.join('; ')}`,
    );
  }

  session.setPageLabels(plan.entries);
}

async function commitStructuralMutationSession(
  session: PdfMutationSession,
  beforeGraph: PageGraph<PageNode>,
  afterGraph: PageGraph<PageNode>,
): Promise<PdfMutationCommitResult> {
  applyStructuralPageLabelsToMutationSession(
    beforeGraph,
    afterGraph,
    session,
  );
  const committed = await session.commit();
  assertMutationSessionPageCount(
    committed.pageCount,
    afterGraph,
  );
  return committed;
}

async function buildImportedDonorNodes(
  donor: ResolvedAdmittedDonorPdf,
  context: ResolvedCommandContext,
  command: PdfCommand,
  kind: 'insert' | 'merge',
  ordinalOffset: number,
  signal?: AbortSignal,
  donorPageIndices?: number[],
): Promise<PageNode[]> {
  const donorGraph = await buildPageGraphFromPdfBytes(
    donor.bytes,
    `${context.documentKey}::donor::${command.id}::${donor.inputIndex}`,
    signal,
  );

  if (donorGraph.pages.length !== donor.pageCount) {
    throw new Error(
      `Donor PageGraph count ${donorGraph.pages.length} does not match admitted page count ${donor.pageCount}`,
    );
  }

  const pagesToImport = donorPageIndices && donorPageIndices.length > 0
    ? donorPageIndices.map((idx) => {
        const page = donorGraph.pages[idx];
        if (!page) {
          throw new Error(
            `Donor page index ${idx} is outside 0..${Math.max(
              0,
              donorGraph.pages.length - 1,
            )}.`,
          );
        }
        return page;
      })
    : donorGraph.pages;

  return importedPageNodes(pagesToImport, {
    documentKey: context.documentKey,
    commandId: command.id,
    kind,
    ordinalOffset,
  });
}

interface ApplyMutationOptions {
  nextWriterAssets?: import('./transaction/documentTransaction').CommitDocumentMutationInput['nextWriterAssets'];
  nativeChangesMaterialized?: import('./transaction/documentTransaction').CommitDocumentMutationInput['nativeChangesMaterialized'];
  ocrPagePolicy?: OcrPageMutationPolicy;
  ocrCropChanges?: ReadonlyMap<number, import('@/core/pdf-mutation/pdfMarginCropping').PageCropChange>;
  revisionMetadata?: DocumentMutationRevisionMetadata;
}

async function applyMutation(
  input: OwnedCommandInput,
  beforeBytes: Uint8Array,
  afterBytes: Uint8Array,
  nextAnnotations?: PdfAnnotation[],
  nextWriterElements?: WriterElementV2[],
  nextSelectedPages?: number[],
  nextCurrentPage?: number,
  nextPageGraph?: PageGraph<PageNode> | null,
  options?: ApplyMutationOptions,
): Promise<{ nextBytes: Uint8Array; nextPageCount: number }> {
  const { command } = input;
  assertDocumentMutationOwner(input.owner);
  return commitDocumentMutation({
    owner: input.owner,
    assertPreparedOutputSource:input.assertPreparedOutputSource,
    command,
    label: commandLabel(command),
    beforeBytes,
    afterBytes,
    nextAnnotations,
    nextWriterElements,
    nextWriterAssets:options?.nextWriterAssets,
    nextSelectedPages,
    nextCurrentPage,
    nextPageGraph,
    ocrPagePolicy: options?.ocrPagePolicy,
    ocrCropChanges: options?.ocrCropChanges,
    revisionMetadata: options?.revisionMetadata,
    nativeChangesMaterialized: options?.nativeChangesMaterialized,
    executionMode: input.executionMode,
    recoveryRevision:
      input.recoveryRevision,
    signal: input.signal,
  });
}

async function applyCommittedSessionMutation(
  input: OwnedCommandInput,
  beforeBytes: Uint8Array,
  beforePageCount: number,
  committed: PdfMutationCommitResult,
  nextAnnotations?: PdfAnnotation[],
  nextWriterElements?: WriterElementV2[],
  nextSelectedPages?: number[],
  nextCurrentPage?: number,
  nextPageGraph?: PageGraph<PageNode> | null,
  options?: Omit<ApplyMutationOptions, 'revisionMetadata'>,
): Promise<{ nextBytes: Uint8Array; nextPageCount: number }> {
  return applyMutation(
    input,
    beforeBytes,
    committed.bytes,
    nextAnnotations,
    nextWriterElements,
    nextSelectedPages,
    nextCurrentPage,
    nextPageGraph,
    {
      ...options,
      revisionMetadata: {
        beforePageCount,
        afterPageCount: committed.pageCount,
      },
    },
  );
}

/** Prepare native changes once, before transforming their source revision. */
async function prepareStructuralAnnotationState(input: OwnedCommandInput, context: ResolvedCommandContext) {
  const state = useAnnotationStore.getState();
  const annotations = state.annotations;
  const tombstones = state.nativeDeletionTombstones;
  const pendingNative = tombstones.length > 0 || annotations.some(a =>
    Boolean(a.data.nativeCopySource || (a.data.nativeSourceRef && a.data.nativeEditProvenance)));
  if (!pendingNative) return { bytes: context.workingBytes, annotations, snapshot: undefined, warning: undefined };
  try {
    const authorization = await getVerifiedNativeAuthorization();
    const prepared = await materializeCopiedAnnotations(context.workingBytes, annotations, authorization);
    assertDocumentMutationOwner(input.owner);
    throwIfAborted(input.signal, 'prepare structural annotations');
    if (useAnnotationStore.getState().annotations !== annotations
      || useAnnotationStore.getState().nativeDeletionTombstones !== tombstones) {
      throw new Error('New annotation changes arrived during preparation');
    }
    return { ...prepared, snapshot: { annotations, tombstones }, warning: undefined };
  } catch (cause) {
    assertDocumentMutationOwner(input.owner);
    throwIfAborted(input.signal, 'prepare structural annotations');
    return { bytes: context.workingBytes, annotations, snapshot: undefined,
      warning: 'Native edits could not be materialized: ' + String(cause) };
  }
}
type StructuralPreparation = Awaited<ReturnType<typeof prepareStructuralAnnotationState>>;
function structuralRecoveryCopy(input: OwnedCommandInput, context: ResolvedCommandContext,
  committed: PdfMutationCommitResult, warning: string): CommandResult {
  assertDocumentMutationOwner(input.owner);
  throwIfAborted(input.signal, 'deliver structural recovery copy');
  const name = context.fileName.replace(/\.pdf$/i, '') + '-' +
    input.command.type.toLowerCase().replaceAll('_', '-') + '-source-with-warnings.pdf';
  const message = 'Requested page operation completed in a separate source copy only; the active document is unchanged. Pending annotation, form and Writer edits remain open and may not be included. ' + warning;
  return { ...commandSuccess(input.command, false, message, undefined, undefined,
    [{ kind: 'pdf', name, bytes: committed.bytes }]), outcome: 'recovered', warnings: [message] };
}
async function finishStructuralPageMutation(input: OwnedCommandInput, context: ResolvedCommandContext,
  pageCount: number, committed: PdfMutationCommitResult, prepared: StructuralPreparation,
  message: string, annotations: PdfAnnotation[], writer: WriterElementV2[] | undefined,
  graph: PageGraph<PageNode>, options?: ApplyMutationOptions): Promise<CommandResult> {
  if (prepared.warning) return structuralRecoveryCopy(input, context, committed, prepared.warning);
  if (prepared.snapshot && (useAnnotationStore.getState().annotations !== prepared.snapshot.annotations
    || useAnnotationStore.getState().nativeDeletionTombstones !== prepared.snapshot.tombstones)) {
    return structuralRecoveryCopy(input, context, committed, 'Newer annotation edits remain open.');
  }
  try {
    const result = await applyCommittedSessionMutation(input, context.workingBytes, pageCount, committed,
      annotations, writer, undefined, undefined, graph,
      { ...options, nativeChangesMaterialized: prepared.snapshot });
    const output=commandSuccess(input.command, true, message, result.nextBytes, result.nextPageCount);
    if(committed.warnings?.length)return {...output,outcome:'completed_with_warnings',warnings:committed.warnings,message:message+'. '+committed.warnings.join(' ')};
    return output;
  } catch (cause) {
    if (!isDocumentMutationTransactionError(cause)) throw cause;
    return structuralRecoveryCopy(input, context, committed, cause.message);
  }
}

async function executePageBoundsCommand(input: OwnedCommandInput, context: ResolvedCommandContext): Promise<CommandResult> {
  const { command } = input;
  if (command.type !== 'CROP_PAGES' && command.type !== 'RESIZE_PAGES') throw new Error('Unexpected page bounds command.');
  const prepared = await prepareStructuralAnnotationState(input, context);
  const session = await pdfLibMutationEngine.open({ bytes: prepared.bytes, signal: input.signal });
  try {
    assertDocumentMutationOwner(input.owner);
    const pageCount = session.pageCount;
    const source = await resolveStructuralPageGraph(context, input, pageCount);
    const resized = command.type === 'RESIZE_PAGES' ? session.resizePagesAtOriginalScale(command.payload) : null;
    const changes = new Map((resized ?? (command.type === 'CROP_PAGES' ? session.cropPages(command.payload) : [])).map(change => [change.pageIndex, change]));
    if (!changes.size) return commandSuccess(command, false, 'No page boundaries changed.');
    const nextGraph = { ...source, pages: source.pages.map((node, index) => {
      const change = changes.get(index);
      return change ? { ...node, width: change.next.width * change.userUnit, height: change.next.height * change.userUnit } : node;
    }) };
    const annotations = normalizeAnnotationPageAnchors(prepared.annotations, source)
      .map(annotation => remapCropAnnotation(annotation, changes.get(annotation.pageNumber - 1)));
    const liveWriter = useWriterV2Store.getState().elements;
    const writer = activePdfOverlayWriterElements()?.map(element => remapCropWriter(element, changes));
    const committed = await session.commit();
    if (writer && liveWriter !== useWriterV2Store.getState().elements) {
      return structuralRecoveryCopy(input, context, committed, 'Newer Writer edits remain open.');
    }
    const resizeMessage = resized ? `Resized ${resized.length} page(s) at original scale.` +
      (resized.some(plan => plan.clipsVisibleArea) ? ' A smaller sheet may hide content at its edges.' : '') +
      (resized.some(plan => plan.exposesOutsidePreviousBoundary) ? ' Previously clipped annotations can become visible on expanded paper.' : '') : '';
    return await finishStructuralPageMutation(input, context, pageCount, committed, prepared,
      command.type === 'RESIZE_PAGES' ? resizeMessage : command.payload.mode === 'reset' ? `Restored the original visible boundary on ${changes.size} page(s).`
        : `Cropped ${changes.size} page(s) without deleting or scaling content.`, annotations, writer, nextGraph, { ocrCropChanges: changes });
  } finally {
    session.dispose();
  }
}

async function executeRotatePagesCommand(
  input: OwnedCommandInput,
  context: ResolvedCommandContext,
  sessionPageGraph: PageGraph<PageNode> | null,
): Promise<CommandResult> {
  const { command } = input;
  if (command.type !== 'ROTATE_PAGES') {
    throw new Error('Rotation handler received a non-rotation command.');
  }

  const prepared = await prepareStructuralAnnotationState(input, context);

  const mutationSession = await pdfLibMutationEngine.open({
    bytes: prepared.bytes,
    signal: input.signal,
  });

  try {
    assertDocumentMutationOwner(input.owner);
    const pageCount = mutationSession.pageCount;

    if (
      sessionPageGraph
      && sessionPageGraph.pages.length !== pageCount
    ) {
      throw new Error(
        `PageGraph count ${sessionPageGraph.pages.length} does not match mutation-session page count ${pageCount}.`,
      );
    }

    const {
      pageIndices: requested,
      angle,
    } = command.payload;
    const pageIndices = sanitizePageIndices(
      requested,
      pageCount,
    );

    if (pageIndices.length === 0) {
      return commandError(
        command,
        'VALIDATION_FAILED',
        'No pages selected for rotation.',
      );
    }

    const pageGraph = await resolveStructuralPageGraph(
      context,
      input,
      pageCount,
    );
    const rotations = pageIndices.map((pageIndex) => {
      const page = pageGraph.pages[pageIndex];
      if (!page) {
        throw new Error(
          `PageGraph is missing page index ${pageIndex}`,
        );
      }

      const metrics = mutationSession.getPageMetrics(
        pageIndex,
      );

      return {
        pageIndex,
        angle,
        width: metrics.displayWidth ?? (metrics.rotation % 180 ? metrics.height : metrics.width),
        height: metrics.displayHeight ?? (metrics.rotation % 180 ? metrics.width : metrics.height),
      };
    });

    const nextPageGraph = rotatePagesInGraph(
      pageGraph,
      pageIdsAtIndices(pageGraph, pageIndices),
      angle,
    );
    const anchoredAnnotations =
      normalizeAnnotationPageAnchors(
        prepared.annotations,
        pageGraph,
      );
    const nextAnnotations =
      reanchorAnnotationsAfterPageGraphChange(
        remapAfterRotate(
          anchoredAnnotations,
          rotations,
        ),
        pageGraph,
        nextPageGraph,
      );
    const writerElements =
      activePdfOverlayWriterElements();
    const nextWriterElements = writerElements
      ? reanchorWriterElementsAfterPageGraphChange(
          remapWriterAfterRotate(
            normalizeWriterPageAnchors(
              writerElements,
              pageGraph,
            ),
            rotations,
          ),
          pageGraph,
          nextPageGraph,
        )
      : undefined;

    mutationSession.rotatePages(pageIndices, angle);
    const committed = await mutationSession.commit();

    if (
      committed.pageCount !==
      nextPageGraph.pages.length
    ) {
      throw new Error(
        `Mutation-session page count ${committed.pageCount} does not match target PageGraph count ${nextPageGraph.pages.length}.`,
      );
    }

    return await finishStructuralPageMutation(input, context, pageCount, committed, prepared,
      'Pages rotated', nextAnnotations, nextWriterElements, nextPageGraph);

  } finally {
    mutationSession.dispose();
  }
}

function usesPersistentMutationSession(
  type: PdfCommand['type'],
): boolean {
  return (
    type === 'REORDER_PAGES'
    || type === 'REORDER_PAGES_BY_ORDER'
    || type === 'DELETE_PAGES'
    || type === 'INSERT_BLANK_PAGE'
    || type === 'DUPLICATE_PAGES'
    || type === 'INSERT_PAGES'
    || type === 'REPLACE_PAGE'
    || type === 'MERGE_PDF'
    || type === 'SET_PAGE_LABELS'
    || type === 'DRAW_TEXT_ON_PAGES'
    || type === 'REPLACE_EXISTING_TEXT'
    || type === 'RECONSTRUCT_EXISTING_TEXT'
    || type === 'REPLACE_EXISTING_PARAGRAPH'
    || type === 'BATCH_REPLACE_EXISTING_TEXT'
    || type === 'EDIT_TABLE_CELL_TEXT'
    || type === 'DELETE_EXISTING_TEXT'
    || type === 'REPLACE_MULTI_COLUMN_PARAGRAPH'
    || type === 'CONVERT_OCR_TO_NATIVE_TEXT'
    || type === 'REFLOW_CROSS_PAGE_TEXT'
    || type === 'MOVE_EXISTING_TEXT_BLOCK'
    || type === 'RESIZE_EXISTING_TEXT_BLOCK'
    || type === 'DRAW_REDACTION_BOX'
    || type === 'APPLY_HEADER_FOOTER_TEMPLATE'
  );
}

function requirePersistentMutationSession(
  session: PdfMutationSession | null,
): PdfMutationSession {
  if (!session) {
    throw new Error(
      'Persistent PDF mutation session was not opened for this command.',
    );
  }
  return session;
}

function assertMutationSessionPageCount(
  pageCount: number,
  pageGraph: PageGraph<PageNode>,
): void {
  if (pageCount !== pageGraph.pages.length) {
    throw new Error(
      `Mutation-session page count ${pageCount} does not match target PageGraph count ${pageGraph.pages.length}.`,
    );
  }
}

export async function dispatchPdfCommand(
  execution: CommandExecutionInput,
  owner: DocumentMutationOwner = captureDocumentMutationOwner(),
): Promise<CommandResult> {
  const input: OwnedCommandInput = { ...execution, owner };
  const { command } = input;
  try {
    assertDocumentMutationOwner(owner);
  } catch (error) {
    return commandError(command, 'STALE_DOCUMENT', (error as Error).message);
  }

  const stale = assertCommandDocumentCurrent(input);
  if (stale) return stale;

  const context = resolveContext(input);
  if (!context) {
    return commandError(
      command,
      'NO_WORKING_DOCUMENT',
      'No working document is available in the session.',
    );
  }

  let commandMutationSession: PdfMutationSession | null = null;

  try {
    throwIfAborted(input.signal, `command ${command.type}: before execution`);
    const sessionPageGraph =
      useSessionStore.getState().pageGraph;

    if (command.type === 'CROP_PAGES' || command.type === 'RESIZE_PAGES') return await executePageBoundsCommand(input, context);

    if (command.type === 'ROTATE_PAGES') {
      return await executeRotatePagesCommand(
        input,
        context,
        sessionPageGraph,
      );
    }

    const annotationState = useAnnotationStore.getState();
    const originalAnnotations = annotationState.annotations;
    const altersPages = [
      'REORDER_PAGES', 'REORDER_PAGES_BY_ORDER', 'DELETE_PAGES', 'INSERT_BLANK_PAGE',
      'DUPLICATE_PAGES', 'INSERT_PAGES', 'REPLACE_PAGE', 'MERGE_PDF',
    ].includes(command.type);
    const prepared = altersPages
      ? await prepareStructuralAnnotationState(input, context)
      : { bytes: context.workingBytes, annotations: originalAnnotations, snapshot: undefined, warning: undefined };
    const commandAnnotations = prepared.annotations;
    const mutationBytes = prepared.bytes;

    if (usesPersistentMutationSession(command.type)) {
      commandMutationSession = await pdfLibMutationEngine.open({
        bytes: mutationBytes,
        signal: input.signal,
      });

      assertDocumentMutationOwner(owner);
      if (
        sessionPageGraph
        && sessionPageGraph.pages.length
          !== commandMutationSession.pageCount
      ) {
        throw new Error(
          `PageGraph count ${sessionPageGraph.pages.length} does not match mutation-session page count ${commandMutationSession.pageCount}.`,
        );
      }
    }

    const pageCount =
      sessionPageGraph?.pages.length
      ?? commandMutationSession?.pageCount
      ?? await PdfEditAdapter.countPages(
        context.workingBytes,
      );

    assertDocumentMutationOwner(owner);
    switch (command.type) {
      case 'REORDER_PAGES': {
        const { fromIndex, toIndex } = command.payload;
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        if (!pageGraph.pages[fromIndex]) {
          return commandError(command, 'VALIDATION_FAILED', 'The source page index is invalid.');
        }
        const nextPageGraph = reconcilePageLabelsAfterStructuralChange(
          pageGraph,
          movePageGraphBeforeOriginalTarget(
            pageGraph,
            fromIndex,
            toIndex,
          ),
        );
        const order = orderFromGraphs(pageGraph, nextPageGraph);
        const nextAnnotations = reanchorAnnotationsAfterPageGraphChange(
          commandAnnotations,
          pageGraph,
          nextPageGraph,
        );
        const writerElements = activePdfOverlayWriterElements();
        const nextWriterElements = writerElements
          ? reanchorWriterElementsAfterPageGraphChange(
              writerElements,
              pageGraph,
              nextPageGraph,
            )
          : undefined;
        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        await mutationSession.reorderPages(order);
        const committed =
          await commitStructuralMutationSession(
            mutationSession,
            pageGraph,
            nextPageGraph,
          );
        return await finishStructuralPageMutation(input, context, pageCount, committed, prepared,
          'Page reordered', nextAnnotations, nextWriterElements, nextPageGraph);
      }

      case 'REORDER_PAGES_BY_ORDER': {
        const { order } = command.payload;
        if (order.length !== pageCount) {
          return commandError(command, 'VALIDATION_FAILED', 'Reorder list must include every page exactly once.');
        }
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        const nextPageGraph = reconcilePageLabelsAfterStructuralChange(
          pageGraph,
          reorderPageGraphByOrder(pageGraph, order),
        );
        const nextAnnotations = reanchorAnnotationsAfterPageGraphChange(
          commandAnnotations,
          pageGraph,
          nextPageGraph,
        );
        const writerElements = activePdfOverlayWriterElements();
        const nextWriterElements = writerElements
          ? reanchorWriterElementsAfterPageGraphChange(
              writerElements,
              pageGraph,
              nextPageGraph,
            )
          : undefined;
        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        await mutationSession.reorderPages(order);
        const committed =
          await commitStructuralMutationSession(
            mutationSession,
            pageGraph,
            nextPageGraph,
          );
        return await finishStructuralPageMutation(input, context, pageCount, committed, prepared,
          'Pages reordered', nextAnnotations, nextWriterElements, nextPageGraph);
      }

      case 'EXTRACT_PAGES': {
        const pageIndices = sanitizePageIndices(command.payload.pageIndices, pageCount);
        if (pageIndices.length === 0) {
          return commandError(command, 'VALIDATION_FAILED', 'No pages selected for extraction.');
        }
        const extractedSession=await pdfLibMutationEngine.open({bytes:context.workingBytes,signal:input.signal});
        try{
          const extracted=await extractedSession.extractPages(pageIndices,true);
          assertDocumentMutationOwner(owner);
          const result=commandSuccess(command,false,'Pages extracted',undefined,undefined,[{
            kind:'pdf',name:outputName('extract-pages',pageIndices,command.payload.outputName),bytes:extracted.bytes,
          }]);
          return extracted.warnings?.length?{...result,outcome:'completed_with_warnings',warnings:extracted.warnings,message:result.message+'. '+extracted.warnings.join(' ')}:result;
        }finally{extractedSession.dispose();}
      }

      case 'SPLIT_PAGES':
        // Legacy commands contain no confirmed external receipt. Never allow
        // this shortcut to remove pages; the UI uses verified save then Delete.
        return commandError(command, 'VALIDATION_FAILED',
          'Split requires a verified saved file. Use Split in the toolbar, or Extract before deleting pages.');

      case 'DELETE_PAGES': {
        const pageIndices = sanitizePageIndices(command.payload.pageIndices, pageCount);
        if (pageIndices.length === 0) {
          return commandError(command, 'VALIDATION_FAILED', 'No pages selected for deletion.');
        }
        if (pageIndices.length >= pageCount) {
          return commandError(command, 'VALIDATION_FAILED', 'Cannot delete every page in the document.');
        }
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        const nextPageGraph = reconcilePageLabelsAfterStructuralChange(
          pageGraph,
          removePagesFromGraph(
            pageGraph,
            pageIdsAtIndices(pageGraph, pageIndices),
          ),
        );
        const nextAnnotations = reanchorAnnotationsAfterPageGraphChange(
          commandAnnotations,
          pageGraph,
          nextPageGraph,
        );
        const writerElements = activePdfOverlayWriterElements();
        const nextWriterElements = writerElements
          ? reanchorWriterElementsAfterPageGraphChange(
              writerElements,
              pageGraph,
              nextPageGraph,
            )
          : undefined;
        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        await mutationSession.removePages(pageIndices);
        const committed =
          await commitStructuralMutationSession(
            mutationSession,
            pageGraph,
            nextPageGraph,
          );
        return await finishStructuralPageMutation(input, context, pageCount, committed, prepared,
          'Pages deleted', nextAnnotations, nextWriterElements, nextPageGraph);
      }

      case 'INSERT_PAGES': {
        const donor = resolveDonor(input, command.payload.donorResourceId);
        if (!donor) {
          return commandError(command, 'RESOURCE_MISSING', 'The admitted donor resource is unavailable.');
        }
        assertDonorCommandCurrent(context, input, 'insert donor pages: before mutation');
        const [inspected] = inspectAdmittedDonorPdfs(
          'INSERT_PAGES',
          [donor],
          context.documentKey,
        );
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        const insertedNodes = await buildImportedDonorNodes(
          inspected,
          context,
          command,
          'insert',
          0,
          input.signal,
          command.payload.donorPageIndices,
        );
        const [resolved] = consumeAdmittedDonorPdfs(
          'INSERT_PAGES',
          [donor],
          context.documentKey,
        );
        const nextPageGraph = reconcilePageLabelsAfterStructuralChange(
          pageGraph,
          insertPagesIntoGraph(
            pageGraph,
            command.payload.atIndex,
            insertedNodes,
          ),
        );
        const nextAnnotations = reanchorAnnotationsAfterPageGraphChange(
          commandAnnotations,
          pageGraph,
          nextPageGraph,
        );
        const writerElements = activePdfOverlayWriterElements();
        const nextWriterElements = writerElements
          ? reanchorWriterElementsAfterPageGraphChange(
              writerElements,
              pageGraph,
              nextPageGraph,
            )
          : undefined;
        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        await mutationSession.insertPdf(
          command.payload.atIndex,
          resolved.bytes,
          command.payload.donorPageIndices,
        );
        const committed =
          await commitStructuralMutationSession(
            mutationSession,
            pageGraph,
            nextPageGraph,
          );
        assertDonorCommandCurrent(context, input, 'insert donor pages: before commit');
        return await finishStructuralPageMutation(input, context, pageCount, committed, prepared,
          'Pages inserted', nextAnnotations, nextWriterElements, nextPageGraph);
      }

      case 'INSERT_BLANK_PAGE': {
        const { atIndex, size } = command.payload;
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        const nextPageGraph = reconcilePageLabelsAfterStructuralChange(
          pageGraph,
          insertPagesIntoGraph(
            pageGraph,
            atIndex,
            [createBlankPageNode({
              documentKey: context.documentKey,
              commandId: command.id,
              width: size.width,
              height: size.height,
            })],
          ),
        );
        const nextAnnotations = reanchorAnnotationsAfterPageGraphChange(
          commandAnnotations,
          pageGraph,
          nextPageGraph,
        );
        const writerElements = activePdfOverlayWriterElements();
        const nextWriterElements = writerElements
          ? reanchorWriterElementsAfterPageGraphChange(
              writerElements,
              pageGraph,
              nextPageGraph,
            )
          : undefined;
        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        mutationSession.insertBlankPage(atIndex, size);
        const committed =
          await commitStructuralMutationSession(
            mutationSession,
            pageGraph,
            nextPageGraph,
          );
        return await finishStructuralPageMutation(input, context, pageCount, committed, prepared,
          'Blank page inserted', nextAnnotations, nextWriterElements, nextPageGraph);
      }

      case 'REPLACE_PAGE': {
        const { atIndex, donorResourceId, donorPageIndex } = command.payload;
        const donor = resolveDonor(input, donorResourceId);
        if (!donor) {
          return commandError(command, 'RESOURCE_MISSING', 'The admitted donor resource is unavailable.');
        }
        assertDonorCommandCurrent(context, input, 'replace page: before mutation');
        const [inspected] = inspectAdmittedDonorPdfs('REPLACE_PAGE', [donor], context.documentKey);
        if (
          !Number.isInteger(donorPageIndex)
          || donorPageIndex < 0
          || donorPageIndex >= inspected.pageCount
        ) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            'The selected donor page is outside the admitted donor page range.',
          );
        }
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        const donorGraph = await buildPageGraphFromPdfBytes(
          inspected.bytes,
          `${context.documentKey}::donor::${command.id}::${inspected.inputIndex}`,
          input.signal,
        );
        if (donorGraph.pages.length !== inspected.pageCount) {
          throw new Error(
            `Donor PageGraph count ${donorGraph.pages.length} does not match admitted page count ${inspected.pageCount}`,
          );
        }
        const replacementNode = donorGraph.pages[donorPageIndex];
        if (!replacementNode) {
          return commandError(command, 'VALIDATION_FAILED', 'The donor PageGraph does not contain the selected page.');
        }
        const [resolved] = consumeAdmittedDonorPdfs(
          'REPLACE_PAGE',
          [donor],
          context.documentKey,
        );
        const nextPageGraph = replacePageGraphContent(
          pageGraph,
          atIndex,
          replacementNode,
        );
        const targetPageId = pageGraph.pages[atIndex]?.pageId;
        const nextAnnotations = targetPageId
          ? removeAnnotationsAnchoredToPageIds(
              commandAnnotations,
              pageGraph,
              nextPageGraph,
              [targetPageId],
            )
          : reanchorAnnotationsAfterPageGraphChange(
              commandAnnotations,
              pageGraph,
              nextPageGraph,
            );
        const writerElements = activePdfOverlayWriterElements();
        const nextWriterElements = writerElements
          ? targetPageId
            ? removeWriterElementsAnchoredToPageIds(
                writerElements,
                pageGraph,
                nextPageGraph,
                [targetPageId],
              )
            : reanchorWriterElementsAfterPageGraphChange(
                writerElements,
                pageGraph,
                nextPageGraph,
              )
          : undefined;
        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        await mutationSession.replacePage(
          atIndex,
          resolved.bytes,
          donorPageIndex,
        );
        const committed =
          await commitStructuralMutationSession(
            mutationSession,
            pageGraph,
            nextPageGraph,
          );
        assertDonorCommandCurrent(context, input, 'replace page: before commit');
        return await finishStructuralPageMutation(input, context, pageCount, committed, prepared,
          'Page replaced', nextAnnotations, nextWriterElements, nextPageGraph, targetPageId ? { ocrPagePolicy: { invalidatePageIds: [targetPageId] } } : undefined);
      }

      case 'DUPLICATE_PAGES': {
        const pageIndices = sanitizePageIndices(command.payload.pageIndices, pageCount);
        if (pageIndices.length === 0) {
          return commandError(command, 'VALIDATION_FAILED', 'No pages selected for duplication.');
        }
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        const nextPageGraph = reconcilePageLabelsAfterStructuralChange(
          pageGraph,
          duplicatePagesInGraph(
            pageGraph,
            pageIdsAtIndices(pageGraph, pageIndices),
            (_source, ordinal) => createDuplicatePageId(command.id, ordinal),
          ),
        );
        let annotationDuplicateOrdinal = 0;
        const nextAnnotations = duplicateAnnotationsByPageGraph(
          commandAnnotations,
          pageGraph,
          nextPageGraph,
          pageIdsAtIndices(pageGraph, pageIndices),
          {
            createId: () =>
              derivedCommandEntityId(
                command.id,
                'annotation-duplicate',
                annotationDuplicateOrdinal++,
              ),
            now: commandCreatedAtMs(command),
          },
        );
        const writerElements = activePdfOverlayWriterElements();
        let writerDuplicateOrdinal = 0;
        const nextWriterElements = writerElements
          ? duplicateWriterElementsByPageGraph(
              writerElements,
              pageGraph,
              nextPageGraph,
              pageIdsAtIndices(pageGraph, pageIndices),
              {
                createId: () =>
                  derivedCommandEntityId(
                    command.id,
                    'writer-duplicate',
                    writerDuplicateOrdinal++,
                  ),
                now: command.createdAt,
              },
            )
          : undefined;
        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        await mutationSession.duplicatePages(pageIndices);
        const committed =
          await commitStructuralMutationSession(
            mutationSession,
            pageGraph,
            nextPageGraph,
          );
        return await finishStructuralPageMutation(input, context, pageCount, committed, prepared,
          'Pages duplicated', nextAnnotations, nextWriterElements, nextPageGraph);
      }

      case 'MERGE_PDF': {
        const donorRefs = resolveDonors(input, command.payload.donorResourceIds);
        if (!donorRefs || donorRefs.length === 0) {
          return commandError(command, 'RESOURCE_MISSING', 'No admitted donor resources were provided for merge.');
        }
        assertDonorCommandCurrent(context, input, 'merge donor PDFs: before mutation');
        const inspectedDonors = inspectAdmittedDonorPdfs(
          'MERGE_PDF',
          donorRefs,
          context.documentKey,
        );
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        const isInsert = command.payload.atIndex !== undefined;
        const insertionIndex = Math.min(command.payload.atIndex ?? pageGraph.pages.length, pageGraph.pages.length);
        const importedNodes: PageNode[] = [];
        for (const donor of inspectedDonors) {
          const nodes = await buildImportedDonorNodes(
            donor,
            context,
            command,
            isInsert ? 'insert' : 'merge',
            importedNodes.length,
            input.signal,
          );
          importedNodes.push(...nodes);
        }
        const donors = consumeAdmittedDonorPdfs(
          'MERGE_PDF',
          donorRefs,
          context.documentKey,
        );
        const nextPageGraph = reconcilePageLabelsAfterStructuralChange(
          pageGraph,
          insertPagesIntoGraph(
            pageGraph,
            insertionIndex,
            importedNodes,
          ),
        );
        const nextAnnotations = reanchorAnnotationsAfterPageGraphChange(
          commandAnnotations,
          pageGraph,
          nextPageGraph,
        );
        const writerElements = activePdfOverlayWriterElements();
        const nextWriterElements = writerElements
          ? reanchorWriterElementsAfterPageGraphChange(
              writerElements,
              pageGraph,
              nextPageGraph,
            )
          : undefined;
        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        if (insertionIndex === pageGraph.pages.length) {
          await mutationSession.appendPdfs(donors.map((donor) => donor.bytes));
        } else {
          // All donors modify the same uncommitted PDF. Publish only the complete batch.
          let cursor = insertionIndex;
          for (const donor of donors) {
            await mutationSession.insertPdf(cursor, donor.bytes);
            cursor += donor.pageCount;
          }
        }
        const committed =
          await commitStructuralMutationSession(
            mutationSession,
            pageGraph,
            nextPageGraph,
          );
        assertDonorCommandCurrent(context, input, 'merge donor PDFs: before commit');
        return await finishStructuralPageMutation(input, context, pageCount, committed, prepared,
          isInsert ? 'Pages inserted' : 'Files merged', nextAnnotations, nextWriterElements, nextPageGraph);
      }

      case 'SET_PAGE_LABELS': {
        const pageGraph = await resolveStructuralPageGraph(
          context,
          input,
          pageCount,
        );
        const plan = planPageLabelCommandMutation(
          pageGraph,
          command.payload.ranges,
        );
        if (!plan.ok) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            'The logical page-label configuration is invalid.',
            plan.errors.join('; '),
          );
        }

        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        mutationSession.setPageLabels(plan.entries);
        const committed = await mutationSession.commit();
        assertMutationSessionPageCount(
          committed.pageCount,
          plan.pageGraph,
        );

        const result =
          await applyCommittedSessionMutation(
            input,
            context.workingBytes,
            pageCount,
            committed,
          undefined,
          undefined,
          undefined,
          undefined,
          plan.pageGraph,
        );
        return commandSuccess(
          command,
          true,
          command.payload.ranges.length === 0
            ? 'Logical page labels cleared'
            : 'Logical page labels updated',
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'APPLY_HEADER_FOOTER_TEMPLATE': {
        const pageGraph =
          sessionPageGraph
          && sessionPageGraph.pages.length === pageCount
            ? sessionPageGraph
            : await buildPageGraphFromPdfBytes(
                context.workingBytes,
                context.documentKey,
                input.signal,
              );
        const prepared =
          prepareHeaderFooterTemplateMutation(
            pageGraph,
            command.payload.template,
            {
              fileName: context.fileName,
              now: new Date(command.createdAt),
            },
            input.resources?.binaries,
          );

        if (!prepared.ok) {
          return commandError(
            command,
            prepared.code,
            prepared.errors[0]
              ?? 'Header/footer template execution failed.',
            prepared.errors.slice(1).join('; ')
              || undefined,
          );
        }

        if (!prepared.mutated) {
          return commandSuccess(
            command,
            false,
            prepared.warnings[0]
              ?? 'Header/footer template matched no pages.',
          );
        }

        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        const rendered =
          await mutationSession.applyHeaderFooter(
            prepared.pages,
            prepared.binaryResources,
          );
        const committed = await mutationSession.commit();
        if (committed.pageCount !== pageCount) {
          throw new Error(
            `Header/footer mutation changed page count from ${pageCount} to ${committed.pageCount}.`,
          );
        }

        const warnings = [
          ...prepared.warnings,
          ...rendered.warnings,
        ];
        const result =
          await applyCommittedSessionMutation(
            input,
            context.workingBytes,
            pageCount,
            committed,
        );
        return commandSuccess(
          command,
          true,
          warnings.length > 0
            ? `Header/footer template applied with ${warnings.length} warning(s)`
            : 'Header/footer template applied',
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'DRAW_TEXT_ON_PAGES': {
        const { options } = command.payload;
        const pageIndices = sanitizePageIndices(
          command.payload.pageIndices,
          pageCount,
        );
        if (pageIndices.length === 0) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            'No pages selected for drawing text.',
          );
        }

        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        const now = new Date(command.createdAt);
        await mutationSession.drawText(
          pageIndices.map((pageIndex) => ({
            pageIndex,
            text: resolveLegacyPageTextTokens(
              options.text,
              {
                page: pageIndex + 1,
                pages: pageCount,
                file: context.fileName,
                date: now.toLocaleDateString(),
                enablePageNumberToken:
                  options.pageNumberToken ?? true,
                enableFileNameToken:
                  options.fileNameToken ?? false,
                enableDateToken:
                  options.dateToken ?? false,
              },
            ),
            xPt: options.x,
            yPt: options.y,
            fontSizePt: options.fontSize,
            color: options.color ?? '#111827',
            opacity: options.opacity ?? 0.95,
            align: options.align ?? 'left',
            rotationDegrees: options.rotation,
          })),
        );
        const committed = await mutationSession.commit();
        if (committed.pageCount !== pageCount) {
          throw new Error(
            `Text mutation changed page count from ${pageCount} to ${committed.pageCount}.`,
          );
        }

        const result =
          await applyCommittedSessionMutation(
            input,
            context.workingBytes,
            pageCount,
            committed,
        );
        return commandSuccess(
          command,
          true,
          'Text applied to pages',
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'REPLACE_EXISTING_TEXT': {
        const {
          span,
          intent,
          provenance,
        } = command.payload;
        const pageGraph =
          await resolveStructuralPageGraph(
            context,
            input,
            pageCount,
          );
        const page =
          pageGraph.pages[
            span.pageIndex
          ];
        if (
          !page
          || page.pageId
            !== span.pageId
        ) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            'Existing-text span PageId no longer matches its physical page index.',
          );
        }

        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        const mutation = await mutationSession.replaceExistingText({
            currentRevisionId:
              context.documentKey,
            span,
            intent,
            provenance,
          });
        const committed =
          await mutationSession.commit();
        if (
          committed.pageCount
          !== pageCount
        ) {
          throw new Error(
            `Existing-text mutation changed page count from ${pageCount} to ${committed.pageCount}.`,
          );
        }

        const result =
          await applyCommittedSessionMutation(
            input,
            context.workingBytes,
            pageCount,
            committed,
            undefined,
            undefined,
            undefined,
            undefined,
            pageGraph,
            {
              ocrPagePolicy: {
                invalidatePageIds: [
                  span.pageId,
                ],
              },
            },
          );
        const advisory = mutation.proof.fit.status === 'fits' ? mutation.proof.fit.layoutAdvisory : undefined;
        return commandSuccess(
          command,
          true,
          advisory ? `Existing PDF text replaced. ${advisory}` : 'Existing PDF text replaced',
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'RECONSTRUCT_EXISTING_TEXT': {
        const {
          span,
          intent,
          provenance,
        } = command.payload;
        const pageGraph =
          await resolveStructuralPageGraph(
            context,
            input,
            pageCount,
          );
        const page =
          pageGraph.pages[
            span.pageIndex
          ];
        if (
          !page
          || page.pageId
            !== span.pageId
        ) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            'Reconstructed existing-text span PageId no longer matches its physical page index.',
          );
        }

        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        await mutationSession.reconstructExistingText({
            currentRevisionId:
              context.documentKey,
            span,
            intent,
            provenance,
          });
        const committed =
          await mutationSession.commit();
        if (
          committed.pageCount
          !== pageCount
        ) {
          throw new Error(
            `Reconstructed existing-text mutation changed page count from ${pageCount} to ${committed.pageCount}.`,
          );
        }

        const result =
          await applyCommittedSessionMutation(
            input,
            context.workingBytes,
            pageCount,
            committed,
            undefined,
            undefined,
            undefined,
            undefined,
            pageGraph,
            {
              ocrPagePolicy: {
                invalidatePageIds: [
                  span.pageId,
                ],
              },
            },
          );
        return commandSuccess(
          command,
          true,
          'Existing PDF text reconstructed visually',
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'REPLACE_EXISTING_PARAGRAPH': {
        const { paragraph, intent } = command.payload;
        const pageGraph = await resolveStructuralPageGraph(
          context,
          input,
          pageCount,
        );
        const page = pageGraph.pages[paragraph.pageIndex];
        if (!page || page.pageId !== paragraph.pageId) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            'Existing paragraph PageId no longer matches its physical page index.',
          );
        }

        const mutationSession = requirePersistentMutationSession(
          commandMutationSession,
        );
        await mutationSession.replaceExistingParagraph({
          currentRevisionId: context.documentKey,
          paragraph,
          intent,
        });

        const committed = await mutationSession.commit();
        if (committed.pageCount !== pageCount) {
          throw new Error(
            `Existing-paragraph mutation changed page count from ${pageCount} to ${committed.pageCount}.`,
          );
        }

        const result = await applyCommittedSessionMutation(
          input,
          context.workingBytes,
          pageCount,
          committed,
          undefined,
          undefined,
          undefined,
          undefined,
          pageGraph,
          {
            ocrPagePolicy: {
              invalidatePageIds: [paragraph.pageId],
            },
          },
        );

        return commandSuccess(
          command,
          true,
          'Existing PDF paragraph replaced',
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'BATCH_REPLACE_EXISTING_TEXT': {
        const { items } = command.payload;
        const pageGraph = await resolveStructuralPageGraph(
          context,
          input,
          pageCount,
        );

        for (const item of items) {
          const page = pageGraph.pages[item.pageIndex];
          if (!page || page.pageId !== item.pageId) {
            return commandError(
              command,
              'VALIDATION_FAILED',
              `Batch replace target pageId '${item.pageId}' does not match PageGraph '${page?.pageId ?? 'missing'}'`,
            );
          }
        }

        const mutationSession = requirePersistentMutationSession(
          commandMutationSession,
        );
        const batchResult = await mutationSession.batchReplaceExistingText({
          currentRevisionId: context.documentKey,
          items,
        });

        if (batchResult.replacedCount === 0 && batchResult.failures?.length) {
          return {
            ...commandError(command, 'EXECUTION_FAILED', 'No selected text objects were changed.'),
            batchTextFailures: batchResult.failures,
          };
        }
        const committed = await mutationSession.commit();
        if (committed.pageCount !== pageCount) {
          throw new Error(
            `Batch replacement changed page count from ${pageCount} to ${committed.pageCount}.`,
          );
        }

        const result = await applyCommittedSessionMutation(
          input,
          context.workingBytes,
          pageCount,
          committed,
          undefined,
          undefined,
          undefined,
          undefined,
          pageGraph,
          {
            ocrPagePolicy: {
              invalidatePageIds: batchResult.affectedPageIndices.map(index => pageGraph.pages[index].pageId),
            },
          },
        );

        const failures = batchResult.failures ?? [];
        return {
          ...commandSuccess(
            command, true,
            `Updated ${batchResult.replacedCount} text objects on ${batchResult.affectedPageIndices.length} pages.${failures.length ? ` ${failures.length} could not be changed.` : ''}`,
            result.nextBytes, result.nextPageCount,
          ),
          ...(failures.length ? { batchTextFailures: failures } : {}),
        };
      }

      case 'EDIT_TABLE_CELL_TEXT': {
        const { cell, span, replacementText, alignment, horizontalScalingPercent, styleOverride, pageId } =
          command.payload;
        const pageGraph = await resolveStructuralPageGraph(
          context,
          input,
          pageCount,
        );

        const page = pageGraph.pages[span.pageIndex];
        if (!page || page.pageId !== pageId) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `Table cell edit target pageId '${pageId}' does not match PageGraph '${page?.pageId ?? 'missing'}'`,
          );
        }

        const mutationSession = requirePersistentMutationSession(
          commandMutationSession,
        );
        const cellResult = await mutationSession.editTableCellText({
          cell,
          span,
          replacementText,
          alignment,
          horizontalScalingPercent,
          styleOverride,
          currentRevisionId: context.documentKey,
        });

        const committed = await mutationSession.commit();
        if (committed.pageCount !== pageCount) {
          throw new Error(
            `Table cell edit changed page count from ${pageCount} to ${committed.pageCount}.`,
          );
        }

        const result = await applyCommittedSessionMutation(
          input,
          context.workingBytes,
          pageCount,
          committed,
          undefined,
          undefined,
          undefined,
          undefined,
          pageGraph,
          {
            ocrPagePolicy: {
              invalidatePageIds: [pageId],
            },
          },
        );

        return commandSuccess(
          command,
          true,
          `Edited table cell [R${cell.rowIndex + 1}:C${cell.columnIndex + 1}] (${cellResult.alignment}, ${cellResult.horizontalScalingPercent}%).${cellResult.warning ? ` ${cellResult.warning}` : ''}`,
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'DELETE_EXISTING_TEXT': {
        const { span, intent, provenance, strategy } = command.payload;
        const pageGraph = await resolveStructuralPageGraph(
          context,
          input,
          pageCount,
        );

        const page = pageGraph.pages[span.pageIndex];
        if (!page || page.pageId !== span.pageId) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `Existing text target pageId '${span.pageId}' does not match PageGraph '${page?.pageId ?? 'missing'}'`,
          );
        }

        const mutationSession = requirePersistentMutationSession(commandMutationSession);
        const deletionResult = await mutationSession.deleteExistingText({
          span,
          intent,
          provenance,
          strategy,
          currentRevisionId: context.documentKey,
        });

        const committed = await mutationSession.commit();
        if (committed.pageCount !== pageCount) {
          throw new Error(
            `Delete existing text changed page count from ${pageCount} to ${committed.pageCount}.`,
          );
        }

        const result = await applyCommittedSessionMutation(
          input,
          context.workingBytes,
          pageCount,
          committed,
          undefined,
          undefined,
          undefined,
          undefined,
          pageGraph,
          {
            ocrPagePolicy: {
              invalidatePageIds: [span.pageId],
            },
          },
        );

        return commandSuccess(
          command,
          true,
          `Deleted existing text "${deletionResult.originalText.slice(0, 24)}" (${deletionResult.strategyApplied})`,
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'REPLACE_MULTI_COLUMN_PARAGRAPH': {
        const { pageIndex, pageId, intent } = command.payload;
        if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pageCount) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `Invalid pageIndex ${pageIndex} for document with ${pageCount} pages.`,
          );
        }
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        const page = pageGraph.pages[pageIndex];
        if (!page || page.pageId !== pageId) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `Multi-column target pageId '${pageId}' does not match PageGraph '${page?.pageId ?? 'missing'}'`,
          );
        }

        const mutationSession = requirePersistentMutationSession(commandMutationSession);
        const reflowResult = await mutationSession.replaceMultiColumnParagraph({
          currentRevisionId: context.documentKey,
          pageIndex,
          intent,
        });

        const committed = await mutationSession.commit();
        if (committed.pageCount !== pageCount) {
          throw new Error(
            `Replace multi-column paragraph changed page count from ${pageCount} to ${committed.pageCount}.`,
          );
        }

        const result = await applyCommittedSessionMutation(
          input,
          context.workingBytes,
          pageCount,
          committed,
          undefined,
          undefined,
          undefined,
          undefined,
          pageGraph,
          {
            ocrPagePolicy: {
              invalidatePageIds: [pageId],
            },
          },
        );

        return commandSuccess(
          command,
          true,
          `Replaced multi-column text across ${reflowResult.columnsUsed} column(s) (${reflowResult.totalLinesEmitted} lines)`,
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'CONVERT_OCR_TO_NATIVE_TEXT': {
        const { pageIndex, pageId, intent } = command.payload;
        if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pageCount) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `Invalid pageIndex ${pageIndex} for document with ${pageCount} pages.`,
          );
        }
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        const page = pageGraph.pages[pageIndex];
        if (!page || page.pageId !== pageId) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `OCR reconciliation target pageId '${pageId}' does not match PageGraph '${page?.pageId ?? 'missing'}'`,
          );
        }

        const mutationSession = requirePersistentMutationSession(commandMutationSession);
        const ocrResult = await mutationSession.convertOcrToNativeText({
          currentRevisionId: context.documentKey,
          pageIndex,
          intent,
        });

        const committed = await mutationSession.commit();
        if (committed.pageCount !== pageCount) {
          throw new Error(
            `Convert OCR text changed page count from ${pageCount} to ${committed.pageCount}.`,
          );
        }

        const result = await applyCommittedSessionMutation(
          input,
          context.workingBytes,
          pageCount,
          committed,
          undefined,
          undefined,
          undefined,
          undefined,
          pageGraph,
          {
            ocrPagePolicy: {
              invalidatePageIds: [pageId],
            },
          },
        );

        return commandSuccess(
          command,
          true,
          `Converted OCR text to native PDF text: "${ocrResult.details.textEmitted.slice(0, 24)}"`,
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'REFLOW_CROSS_PAGE_TEXT': {
        const { sourcePageIndex, sourcePageId, targetPageIndex, targetPageId, intent } = command.payload;
        if (!Number.isInteger(sourcePageIndex) || sourcePageIndex < 0 || sourcePageIndex >= pageCount) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `Invalid sourcePageIndex ${sourcePageIndex} for document with ${pageCount} pages.`,
          );
        }
        if (!Number.isInteger(targetPageIndex) || targetPageIndex < 0 || targetPageIndex >= pageCount) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `Invalid targetPageIndex ${targetPageIndex} for document with ${pageCount} pages.`,
          );
        }
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        const sourcePage = pageGraph.pages[sourcePageIndex];
        if (!sourcePage || sourcePage.pageId !== sourcePageId) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `Cross-page reflow source pageId '${sourcePageId}' does not match PageGraph '${sourcePage?.pageId ?? 'missing'}'`,
          );
        }
        const targetPage = pageGraph.pages[targetPageIndex];
        if (!targetPage || targetPage.pageId !== targetPageId) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `Cross-page reflow target pageId '${targetPageId}' does not match PageGraph '${targetPage?.pageId ?? 'missing'}'`,
          );
        }

        const mutationSession = requirePersistentMutationSession(commandMutationSession);
        const reflowResult = await mutationSession.reflowCrossPageText({
          currentRevisionId: context.documentKey,
          intent,
        });

        const committed = await mutationSession.commit();
        if (committed.pageCount !== pageCount) {
          throw new Error(
            `Cross-page text reflow unexpectedly modified page count from ${pageCount} to ${committed.pageCount}`,
          );
        }

        const result = await applyCommittedSessionMutation(
          input,
          context.workingBytes,
          pageCount,
          committed,
          undefined,
          undefined,
          undefined,
          undefined,
          pageGraph,
          {
            ocrPagePolicy: {
              invalidatePageIds: [sourcePageId, targetPageId],
            },
          },
        );

        return commandSuccess(
          command,
          true,
          `Reflowed cross-page text: ${reflowResult.sourceLinesEmitted} lines on page ${sourcePageIndex + 1}, ${reflowResult.targetLinesEmitted} lines on page ${targetPageIndex + 1}`,
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'MOVE_EXISTING_TEXT_BLOCK': {
        const { sourcePageIndex, sourcePageId, intent } = command.payload;
        if (!Number.isInteger(sourcePageIndex) || sourcePageIndex < 0 || sourcePageIndex >= pageCount) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `Invalid sourcePageIndex ${sourcePageIndex} for document with ${pageCount} pages.`,
          );
        }
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        const sourcePage = pageGraph.pages[sourcePageIndex];
        if (!sourcePage || sourcePage.pageId !== sourcePageId) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            `Move text block source pageId '${sourcePageId}' does not match PageGraph '${sourcePage?.pageId ?? 'missing'}'`,
          );
        }

        const mutationSession = requirePersistentMutationSession(commandMutationSession);
        const moveResult = await mutationSession.moveExistingTextBlock({
          currentRevisionId: context.documentKey,
          pageIndex: sourcePageIndex,
          intent,
        });

        const committed = await mutationSession.commit();
        if (committed.pageCount !== pageCount) {
          throw new Error(
            `Move text block unexpectedly modified page count from ${pageCount} to ${committed.pageCount}`,
          );
        }

        const result = await applyCommittedSessionMutation(
          input,
          context.workingBytes,
          pageCount,
          committed,
          undefined,
          undefined,
          undefined,
          undefined,
          pageGraph,
          {
            ocrPagePolicy: {
              invalidatePageIds: [sourcePageId],
            },
          },
        );

        return commandSuccess(
          command,
          true,
          `Moved text frame to (${intent.targetPosition.x}, ${intent.targetPosition.y}) [bounds: ${moveResult.newBounds.width}x${moveResult.newBounds.height}]${moveResult.warnings?.length ? ' — Warning: '+moveResult.warnings.join(' ') : ''}`,
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'RESIZE_EXISTING_TEXT_BLOCK': {
        const { sourcePageIndex, sourcePageId, intent } = command.payload;
        const pageGraph = await resolveStructuralPageGraph(context, input, pageCount);
        if (pageGraph.pages[sourcePageIndex]?.pageId !== sourcePageId || !intent.frame.sourceSpans?.length) {
          return commandError(command, 'VALIDATION_FAILED', 'Select the original PDF text frame again before resizing.');
        }
        const session = requirePersistentMutationSession(commandMutationSession);
        const resized = await session.resizeExistingTextBlock({ currentRevisionId: context.documentKey, pageIndex: sourcePageIndex, intent });
        const committed = await session.commit();
        assertMutationSessionPageCount(committed.pageCount, pageGraph);
        const result = await applyCommittedSessionMutation(input, context.workingBytes, pageCount, committed,
          undefined, undefined, undefined, undefined, pageGraph, { ocrPagePolicy: { invalidatePageIds: [sourcePageId] } });
        return commandSuccess(command, true, `Resized text frame to ${resized.newBounds.width} pt; ${resized.lines.length} lines.`, result.nextBytes, result.nextPageCount);
      }

      case 'DRAW_REDACTION_BOX': {
        const { options } = command.payload;
        const pageIndices = sanitizePageIndices(
          command.payload.pageIndices,
          pageCount,
        );
        if (pageIndices.length === 0) {
          return commandError(
            command,
            'VALIDATION_FAILED',
            'No pages selected for visual masking.',
          );
        }

        const mutationSession =
          requirePersistentMutationSession(
            commandMutationSession,
          );
        mutationSession.drawVisualMasks(
          pageIndices.map((pageIndex) => ({
            pageIndex,
            xPt: options.x,
            yFromTopPt: options.y,
            widthPt: options.width,
            heightPt: options.height,
            fillColor:
              options.fillColor ?? '#ffffff',
          })),
        );
        const committed = await mutationSession.commit();
        if (committed.pageCount !== pageCount) {
          throw new Error(
            `Visual-mask mutation changed page count from ${pageCount} to ${committed.pageCount}.`,
          );
        }

        const result =
          await applyCommittedSessionMutation(
            input,
            context.workingBytes,
            pageCount,
            committed,
        );
        return commandSuccess(
          command,
          true,
          'Visual mask applied. Underlying PDF content was not securely removed.',
          result.nextBytes,
          result.nextPageCount,
        );
      }

      case 'ANNOTATION_CHANGE':
      case 'WRITER_CHANGE':
        return commandError(
          command,
          'VALIDATION_FAILED',
          `${command.type} is recorded by its state store and is not executable as a PDF byte command.`,
        );

      case 'APPLY_WORKING_COPY': {
        const nextBytes = input.resources?.binaries?.[command.payload.binaryResourceId];
        if (!nextBytes) {
          return commandError(command, 'RESOURCE_MISSING', 'The working-copy binary resource is unavailable.');
        }
        const rebuiltPageGraph = await buildPageGraphFromPdfBytes(
          nextBytes,
          `${context.documentKey}::working-copy::${command.id}`,
          input.signal,
        );
        assertDocumentMutationOwner(owner);
        const pendingNative = annotationState.nativeDeletionTombstones.length > 0
          || originalAnnotations.some(item => item.data.nativeCopySource || item.data.nativeEditProvenance);
        if (pendingNative && command.source === 'macro-runner') {
          return structuralRecoveryCopy(input, context, { bytes: nextBytes, pageCount: rebuiltPageGraph.pages.length },
            'Macro output was generated before pending native edits could be materialized.');
        }
        const writerElements = activePdfOverlayWriterElements();
        const sourceLineage = command.payload.pageLineage;
        const sourceGraph = sourceLineage
          ? await resolveStructuralPageGraph(
              context,
              input,
              await PdfEditAdapter.countPages(context.workingBytes),
            )
          : null;
        assertDocumentMutationOwner(owner);
        const ownership = sourceLineage && sourceGraph
          ? resolveMacroPageOwnership(
              sourceGraph,
              rebuiltPageGraph,
              sourceLineage,
              command.id,
              commandAnnotations,
              writerElements ?? undefined,
            )
          : null;
        const nextPageGraph = ownership?.graph ?? rebuiltPageGraph;
        const nextAnnotations = ownership?.annotations
          ?? rebindAnnotationsByPageNumber(commandAnnotations, rebuiltPageGraph);
        let nextWriterElements = ownership
          ? ownership.writerElements
          : writerElements
            ? rebindWriterElementsByPageIndex(writerElements, rebuiltPageGraph)
            : undefined;
        if(input.preparedSplitWriterElements!==undefined){
          if(command.source!=='macro-runner'||!input.assertPreparedOutputSource||!ownership||!sourceLineage||!writerElements)throw Error('Prepared Split overlay requires the captured live source.');
          input.assertPreparedOutputSource();
          const {bindPreparedSplitWriter}=await import('@/core/macro/preparedSplitWriter');
          nextWriterElements=bindPreparedSplitWriter(input.preparedSplitWriterElements,writerElements,nextPageGraph,context.documentKey);
        }
        const stagedAssets=input.resources?.macroWriterAssets;
        if(stagedAssets?.length&&(command.source!=='macro-runner'||!command.payload.macroWriterElements?.length||writerElements===null))throw Error('Writer assets require a corresponding macro overlay.');
        if(command.payload.macroWriterElements?.length){
          if(command.source!=='macro-runner'||writerElements===null)throw Error('No active PDF Writer overlay for detached elements.');
          const additions=command.payload.macroWriterElements.map(element=>{
            const page=nextPageGraph.pages[element.pageIndex];
            if(!page)throw Error('Detached Writer element target page is missing.');
            return {...element,pageId:page.pageId,documentFingerprint:context.documentKey,pdfFlowSlots:element.pdfFlowSlots?.map(slot=>({...slot,pageId:nextPageGraph.pages[slot.pageIndex]?.pageId??'',pageIndex:nextPageGraph.pages[slot.pageIndex]?slot.pageIndex:-1}))};
          });
          nextWriterElements=[...(nextWriterElements??[]),...additions];
        }
        let result: Awaited<ReturnType<typeof applyMutation>>;
        try {
        result = await applyMutation(
          input,
          context.workingBytes,
          nextBytes,
          nextAnnotations,
          nextWriterElements,
          command.payload.selectedPages,
          command.payload.nextCurrentPage,
          nextPageGraph,
          {
            nextWriterAssets:stagedAssets,
            // With authoritative PageIds, OCR and review anchors follow source
            // pages rather than being rebound to unrelated physical indices.
            ocrPagePolicy: ownership
              ? { rebindByPageIndex: false, clearIfPageCountChanged: false }
              : { rebindByPageIndex: true, clearIfPageCountChanged: true },
          },
        );
        } catch (cause) {
          if (command.source !== 'macro-runner' || !isDocumentMutationTransactionError(cause)) throw cause;
          return structuralRecoveryCopy(input, context, { bytes: nextBytes, pageCount: rebuiltPageGraph.pages.length }, cause.message);
        }
        documentBus.emit({ type: 'DOCUMENT_REPLACED' });
        return commandSuccess(
          command,
          true,
          command.payload.reason ?? command.payload.macro?.recipeName ?? 'Working copy applied',
          result.nextBytes,
          result.nextPageCount,
        );
      }
    }

    return commandError(
      command,
      'VALIDATION_FAILED',
      `Unsupported command type: ${(command as { type: string }).type}`,
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Command execution failed';
    if (error instanceof StaleDocumentMutationError) {
      return commandError(command, 'STALE_DOCUMENT', message);
    }
    if (isOperationCancelledError(error)) {
      return commandError(command, 'CANCELLED', message);
    }
    if (isDonorAdmissionBoundaryError(error)) {
      return commandError(command, 'ADMISSION_REJECTED', message);
    }
    if (
      error instanceof
        ExistingTextReplacementError
    ) {
      return commandError(
        command,
        'VALIDATION_FAILED',
        message,
        error.details?.join('; '),
      );
    }
    const details = isDocumentMutationTransactionError(error)
      ? `transaction-stage=${error.stage}`
      : undefined;
    return commandError(command, 'EXECUTION_FAILED', message, details);
  } finally {
    commandMutationSession?.dispose();
  }
}
