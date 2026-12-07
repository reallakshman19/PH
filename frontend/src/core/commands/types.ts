import type { AdmittedDonorPdf } from '@/core/admission/donorPdf';
import type { PageLabelRange } from '@/core/pages/types';
import type { HeaderFooterTemplate } from '@/core/header-footer/types';
import type {
  ExistingTextEditIntent,
  ExistingTextSpan,
  ExistingTextStyleOverride,
} from '@/core/existing-text/types';
import type {
  ExistingTextParagraphBlock,
  ExistingTextParagraphEditIntent,
} from '@/core/existing-text/paragraphTypes';
import type { DetectedTableCell } from '@/core/existing-text/tableCellTypes';
import type { ExistingTextAlign } from '@/core/existing-text/alignmentTypes';
import type {
  ExistingTextSimpleTextOperator,
} from '@/core/existing-text/provenanceTypes';

export type PdfCommandSource =
  | 'toolbar'
  | 'thumbnail-menu'
  | 'thumbnail-drag-drop'
  | 'document-workspace'
  | 'macro-runner'
  | 'shortcut'
  | 'api'
  | 'ai'
  | 'annotation-store'
  | 'writer-store'
  | 'system';

export type PdfCommandRisk =
  | 'safe'
  | 'preview-required'
  | 'confirm-required';

export interface DrawTextCommandOptions {
  text: string;
  x: number;
  y: number;
  fontSize: number;
  color?: string;
  opacity?: number;
  align?: 'left' | 'center' | 'right';
  rotation?: number;
  pageNumberToken?: boolean;
  fileNameToken?: boolean;
  dateToken?: boolean;
}

export interface RedactionBoxCommandOptions {
  x: number;
  y: number;
  width: number;
  height: number;
  fillColor?: string;
}

export interface MacroCommandMetadata {
  recipeId: string;
  recipeName: string;
  stepCount: number;
}

export interface PdfCommandBase<TType extends string, TPayload> {
  id: string;
  type: TType;
  source: PdfCommandSource;
  risk: PdfCommandRisk;
  createdAt: string;
  documentKey: string;
  payload: TPayload;
  groupId?: string;
}

export type ResizePagesCommand = PdfCommandBase<
  'RESIZE_PAGES',
  Omit<import('@/core/pdf-mutation/pdfNativePageResize').NativeResizeOptions, 'signal'>
>;

export type CropPagesCommand = PdfCommandBase<
  'CROP_PAGES',
  Omit<import('@/core/pdf-mutation/pdfMarginCropping').CropMarginOptions, 'signal'>
>;

export type RotatePagesCommand = PdfCommandBase<
  'ROTATE_PAGES',
  { pageIndices: number[]; angle: 90 | 180 | 270 }
>;
export type ReorderPagesCommand = PdfCommandBase<
  'REORDER_PAGES',
  { fromIndex: number; toIndex: number }
>;
export type ReorderPagesByOrderCommand = PdfCommandBase<
  'REORDER_PAGES_BY_ORDER',
  { order: number[] }
>;
export type ExtractPagesCommand = PdfCommandBase<
  'EXTRACT_PAGES',
  { pageIndices: number[]; outputName?: string }
>;
export type SplitPagesCommand = PdfCommandBase<
  'SPLIT_PAGES',
  { pageIndices: number[]; outputName?: string }
>;
export type DeletePagesCommand = PdfCommandBase<
  'DELETE_PAGES',
  { pageIndices: number[] }
>;
export type InsertPagesCommand = PdfCommandBase<
  'INSERT_PAGES',
  {
    atIndex: number;
    donorResourceId: string;
    donorPageIndices?: number[];
  }
>;
export type InsertBlankPageCommand = PdfCommandBase<
  'INSERT_BLANK_PAGE',
  { atIndex: number; size: { width: number; height: number } }
>;
export type ReplacePageCommand = PdfCommandBase<
  'REPLACE_PAGE',
  { atIndex: number; donorResourceId: string; donorPageIndex: number }
>;
export type DuplicatePagesCommand = PdfCommandBase<
  'DUPLICATE_PAGES',
  { pageIndices: number[] }
>;
export type MergePdfCommand = PdfCommandBase<
  'MERGE_PDF',
  { donorResourceIds: string[]; atIndex?: number }
>;
export type SetPageLabelsCommand = PdfCommandBase<
  'SET_PAGE_LABELS',
  { ranges: PageLabelRange[] }
>;
export type ApplyHeaderFooterTemplateCommand = PdfCommandBase<
  'APPLY_HEADER_FOOTER_TEMPLATE',
  { template: HeaderFooterTemplate }
>;
export type DrawTextOnPagesCommand = PdfCommandBase<
  'DRAW_TEXT_ON_PAGES',
  { pageIndices: number[]; options: DrawTextCommandOptions }
>;
export type DrawRedactionBoxCommand = PdfCommandBase<
  'DRAW_REDACTION_BOX',
  { pageIndices: number[]; options: RedactionBoxCommandOptions }
>;
export interface ReplaceExistingTextCommandPayload {
  schemaVersion: 1;
  span: ExistingTextSpan;
  intent: ExistingTextEditIntent;
  provenance:
    ExistingTextSimpleTextOperator;
}
export type ReplaceExistingTextCommand = PdfCommandBase<
  'REPLACE_EXISTING_TEXT',
  ReplaceExistingTextCommandPayload
>;
export type ReconstructExistingTextCommandPayload =
  ReplaceExistingTextCommandPayload;
export type ReconstructExistingTextCommand = PdfCommandBase<
  'RECONSTRUCT_EXISTING_TEXT',
  ReconstructExistingTextCommandPayload
>;
export interface ReplaceExistingParagraphCommandPayload {
  schemaVersion: 1;
  paragraph: ExistingTextParagraphBlock;
  intent: ExistingTextParagraphEditIntent;
}
export type ReplaceExistingParagraphCommand = PdfCommandBase<
  'REPLACE_EXISTING_PARAGRAPH',
  ReplaceExistingParagraphCommandPayload
>;
export interface BatchReplaceExistingTextCommandItem {
  pageIndex: number;
  pageId: string;
  span: ExistingTextSpan;
  replacementText: string;
  capability?: import('@/adapters/pdf-text/PdfLibExistingTextUiEvaluation').ExistingTextUiCapability;
}
export interface BatchReplaceExistingTextCommandPayload {
  schemaVersion: 1;
  items: BatchReplaceExistingTextCommandItem[];
}
export type BatchReplaceExistingTextCommand = PdfCommandBase<
  'BATCH_REPLACE_EXISTING_TEXT',
  BatchReplaceExistingTextCommandPayload
>;
export interface EditTableCellTextCommandPayload {
  schemaVersion: 1;
  pageId: string;
  cell: DetectedTableCell;
  span: ExistingTextSpan;
  replacementText: string;
  alignment?: ExistingTextAlign;
  horizontalScalingPercent?: number;
  styleOverride?: ExistingTextStyleOverride;
}
export type EditTableCellTextCommand = PdfCommandBase<
  'EDIT_TABLE_CELL_TEXT',
  EditTableCellTextCommandPayload
>;
export interface DeleteExistingTextCommandPayload {
  schemaVersion: 1;
  span: ExistingTextSpan;
  intent: import('@/core/existing-text/erasureTypes').ExistingTextDeleteIntent;
  provenance?: import('@/core/existing-text/provenanceTypes').ExistingTextSimpleTextOperator;
  strategy?: import('@/core/existing-text/erasureTypes').ExistingTextDeleteStrategy;
}
export type DeleteExistingTextCommand = PdfCommandBase<
  'DELETE_EXISTING_TEXT',
  DeleteExistingTextCommandPayload
>;
export interface ReplaceMultiColumnParagraphCommandPayload {
  schemaVersion: 1;
  pageIndex: number;
  pageId: string;
  intent: import('@/core/existing-text/columnFlowTypes').MultiColumnParagraphIntent;
}
export type ReplaceMultiColumnParagraphCommand = PdfCommandBase<
  'REPLACE_MULTI_COLUMN_PARAGRAPH',
  ReplaceMultiColumnParagraphCommandPayload
>;
export interface ConvertOcrToNativeTextCommandPayload {
  schemaVersion: 1;
  pageIndex: number;
  pageId: string;
  intent: import('@/core/existing-text/ocrNativeReconciliationTypes').OcrTextReconciliationIntent;
}
export type ConvertOcrToNativeTextCommand = PdfCommandBase<
  'CONVERT_OCR_TO_NATIVE_TEXT',
  ConvertOcrToNativeTextCommandPayload
>;
export interface ReflowCrossPageTextCommandPayload {
  schemaVersion: 1;
  sourcePageIndex: number;
  sourcePageId: string;
  targetPageIndex: number;
  targetPageId: string;
  intent: import('@/core/existing-text/crossPageFlowTypes').CrossPageFlowIntent;
}
export type ReflowCrossPageTextCommand = PdfCommandBase<
  'REFLOW_CROSS_PAGE_TEXT',
  ReflowCrossPageTextCommandPayload
>;
export interface MoveExistingTextBlockCommandPayload {
  schemaVersion: 1;
  sourcePageIndex: number;
  sourcePageId: string;
  sourceRevisionId?: string;
  intent: import('@/core/existing-text/frameManipulationTypes').MoveTextFrameIntent;
}
export type MoveExistingTextBlockCommand = PdfCommandBase<
  'MOVE_EXISTING_TEXT_BLOCK',
  MoveExistingTextBlockCommandPayload
>;
export interface ResizeExistingTextBlockCommandPayload {
  schemaVersion: 1;
  sourcePageIndex: number;
  sourcePageId: string;
  sourceRevisionId?: string;
  intent: import('@/core/existing-text/frameManipulationTypes').ResizeTextFrameIntent;
}
export type ResizeExistingTextBlockCommand = PdfCommandBase<
  'RESIZE_EXISTING_TEXT_BLOCK',
  ResizeExistingTextBlockCommandPayload
>;
export type AnnotationChangeCommand = PdfCommandBase<
  'ANNOTATION_CHANGE',
  { action: string; annotationIds: string[] }
>;
export type WriterChangeCommand = PdfCommandBase<
  'WRITER_CHANGE',
  { action: string; elementIds: string[] }
>;

export type ApplyWorkingCopyCommand = PdfCommandBase<
  'APPLY_WORKING_COPY',
  {
    binaryResourceId: string;
    nextPageCount?: number;
    reason?: string;
    macro?: MacroCommandMetadata;
    selectedPages?: number[];
    /** One-based current source page after the macro's structural transforms. */
    nextCurrentPage?: number;
    /** Verified source-page ownership after structural macro execution. */
    pageLineage?: import('@/core/macro/pageLineage').MacroPageLineageEntry[];
    /** New detached Writer objects use final output page positions; command binds stable PageIds. */
    macroWriterElements?: import('@/core/writer-v2/types').WriterElementV2[];
  }
>;

export type PdfCommand =
  | ResizePagesCommand
  | CropPagesCommand
  | RotatePagesCommand
  | ReorderPagesCommand
  | ReorderPagesByOrderCommand
  | ExtractPagesCommand
  | SplitPagesCommand
  | DeletePagesCommand
  | InsertPagesCommand
  | InsertBlankPageCommand
  | ReplacePageCommand
  | DuplicatePagesCommand
  | MergePdfCommand
  | SetPageLabelsCommand
  | ApplyHeaderFooterTemplateCommand
  | DrawTextOnPagesCommand
  | DrawRedactionBoxCommand
  | ReplaceExistingTextCommand
  | ReconstructExistingTextCommand
  | ReplaceExistingParagraphCommand
  | BatchReplaceExistingTextCommand
  | EditTableCellTextCommand
  | DeleteExistingTextCommand
  | ReplaceMultiColumnParagraphCommand
  | ConvertOcrToNativeTextCommand
  | ReflowCrossPageTextCommand
  | MoveExistingTextBlockCommand
  | ResizeExistingTextBlockCommand
  | AnnotationChangeCommand
  | WriterChangeCommand
  | ApplyWorkingCopyCommand;

export type PdfCommandType = PdfCommand['type'];
export type PdfCommandOfType<TType extends PdfCommandType> = Extract<
  PdfCommand,
  { type: TType }
>;
export type PdfCommandPayload<TType extends PdfCommandType> =
  PdfCommandOfType<TType>['payload'];

export type PdfCommandDraft = {
  [TType in PdfCommandType]: {
    type: TType;
    payload: PdfCommandPayload<TType>;
  };
}[PdfCommandType];

export interface CreatePdfCommandInput<TType extends PdfCommandType> {
  type: TType;
  source: PdfCommandSource;
  documentKey: string;
  payload: PdfCommandPayload<TType>;
  risk?: PdfCommandRisk;
  id?: string;
  createdAt?: string;
  groupId?: string;
}

export interface CommandResources {
  donors?: Readonly<Record<string, AdmittedDonorPdf>>;
  binaries?: Readonly<Record<string, Uint8Array>>;
  /** Transient asset records; the journal keeps model references, not image payloads. */
  macroWriterAssets?: readonly import('@/core/writer-v2/persistence/indexedDbWriterStore').WriterAssetRecordV2[];
}

export interface CommandContext {
  currentPage: number;
  selectedPages: number[];
  fileName: string;
  documentKey: string;
}

export type CommandExecutionMode =
  | 'normal'
  | 'recovery-replay';

export interface CommandExecutionInput {
  /** Runtime-only source check for an already prepared destructive output. */
  assertPreparedOutputSource?:()=>void;
  /** Runtime-only replacement of the captured Writer overlay after a direct Split. */
  preparedSplitWriterElements?:readonly import('@/core/writer-v2/types').WriterElementV2[];
  command: PdfCommand;
  resources?: CommandResources;
  workingBytes?: Uint8Array;
  context?: Partial<CommandContext>;
  signal?: AbortSignal;
  /**
   * Recovery replay reuses canonical mutation behavior while suppressing new
   * history/journal publication. It is reserved for validated durable-journal
   * reconstruction, not ordinary UI/API execution.
   */
  executionMode?: CommandExecutionMode;
  /**
   * Recovery-only immutable revision bytes already committed by the durable
   * journal. Canonical replay reconstructs application state, but these bytes
   * remain the binary authority so replay does not depend on serializer
   * byte-for-byte determinism.
   */
  recoveryRevision?: {
    revisionId: string;
    bytes: Uint8Array;
  };
}

export interface CommandArtifact {
  kind: 'pdf' | 'json' | 'text';
  name: string;
  bytes: Uint8Array;
}

export type CommandErrorCode =
  | 'NO_WORKING_DOCUMENT'
  | 'STALE_DOCUMENT'
  | 'VALIDATION_FAILED'
  | 'RESOURCE_MISSING'
  | 'ADMISSION_REJECTED'
  | 'CANCELLED'
  | 'EXECUTION_FAILED'
  | 'UNKNOWN_COMMAND';

export interface CommandError {
  code: CommandErrorCode;
  message: string;
  details?: string;
}

export type CommandOutcome = 'completed' | 'completed_with_warnings' | 'partially_completed' | 'recovered' | 'not_completed';

export interface CommandResult {
  outcome?: CommandOutcome;
  warnings?: string[];
  success: boolean;
  commandId: string;
  commandType: PdfCommandType;
  source: PdfCommandSource;
  mutated: boolean;
  message: string;
  nextBytes?: Uint8Array;
  nextPageCount?: number;
  artifacts?: CommandArtifact[];
  batchTextFailures?: import('@/core/existing-text/batchFindReplaceTypes').BatchTextReplaceFailure[];
  error?: CommandError;
}

const PREVIEW_REQUIRED_TYPES = new Set<PdfCommandType>([
  'DELETE_PAGES',
  'SPLIT_PAGES',
  'REPLACE_PAGE',
  'REORDER_PAGES',
  'REORDER_PAGES_BY_ORDER',
  'REPLACE_EXISTING_TEXT',
  'RECONSTRUCT_EXISTING_TEXT',
  'REPLACE_EXISTING_PARAGRAPH',
  'BATCH_REPLACE_EXISTING_TEXT',
  'EDIT_TABLE_CELL_TEXT',
  'DELETE_EXISTING_TEXT',
  'REPLACE_MULTI_COLUMN_PARAGRAPH',
  'CONVERT_OCR_TO_NATIVE_TEXT',
  'REFLOW_CROSS_PAGE_TEXT',
  'MOVE_EXISTING_TEXT_BLOCK',
  'RESIZE_EXISTING_TEXT_BLOCK',
]);

export function defaultRiskForCommand(type: PdfCommandType): PdfCommandRisk {
  return PREVIEW_REQUIRED_TYPES.has(type) ? 'preview-required' : 'safe';
}

export function createPdfCommand<TType extends PdfCommandType>(
  input: CreatePdfCommandInput<TType>,
): PdfCommandOfType<TType> {
  const command = {
    id: input.id ?? createCommandId(),
    type: input.type,
    source: input.source,
    risk: input.risk ?? defaultRiskForCommand(input.type),
    createdAt: input.createdAt ?? new Date().toISOString(),
    documentKey: input.documentKey,
    payload: input.payload,
    ...(input.groupId ? { groupId: input.groupId } : {}),
  };

  // The generic input couples the command discriminator with its payload.
  // TypeScript cannot reduce Extract over a generic discriminator here.
  return command as unknown as PdfCommandOfType<TType>;
}

export function materializePdfCommand(
  draft: PdfCommandDraft,
  source: PdfCommandSource,
  documentKey: string,
  options?: {
    risk?: PdfCommandRisk;
    id?: string;
    createdAt?: string;
    groupId?: string;
  },
): PdfCommand {
  return {
    id: options?.id ?? createCommandId(),
    type: draft.type,
    source,
    risk: options?.risk ?? defaultRiskForCommand(draft.type),
    createdAt: options?.createdAt ?? new Date().toISOString(),
    documentKey,
    payload: draft.payload,
    ...(options?.groupId ? { groupId: options.groupId } : {}),
  } as PdfCommand;
}

export function isPdfCommandSerializable(command: PdfCommand): boolean {
  try {
    const json = JSON.stringify(command);
    if (!json) return false;
    const parsed = JSON.parse(json) as unknown;
    return Boolean(parsed && typeof parsed === 'object');
  } catch {
    return false;
  }
}

function createCommandId(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === 'function') {
    return cryptoObject.randomUUID();
  }
  return `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
