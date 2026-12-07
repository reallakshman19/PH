export type PageSelector =
  | { mode: 'all' }
  | { mode: 'current' }
  | { mode: 'selected' }
  | { mode: 'range'; from: number; to: number }
  | { mode: 'list'; pages: number[] }
  | { mode: 'odd' }
  | { mode: 'even' };

export type InsertPosition =
  | { mode: 'before'; page: number }
  | { mode: 'after'; page: number }
  | { mode: 'before-current' }
  | { mode: 'after-current' }
  | { mode: 'start' }
  | { mode: 'end' };

import type { ContentBlock } from './layout/LayoutEngine';
import type { MacroExecutionBudget, MacroResourceLimits } from './resourceBudget';

import type { AppearanceReplacementRule } from '../annotations/appearanceQueries';

export type MacroStep = { enabled?: boolean } & (
  | { op: 'replace_annotation_properties'; selector: PageSelector; rules: AppearanceReplacementRule[] }
  | {
      op: 'add_content_page';
      position: InsertPosition;
      size?: 'a4' | 'letter';
      background?: string;
      blocks: ContentBlock[];
    }
  | {
      op: 'add_image_header_page';
      position: InsertPosition;
      imageSrc?: string;
      donorFileId?: string;
      headerHeight?: number;
      title: string;
      subtitle?: string;
      bodyMarkdown?: string;
      size?: 'a4' | 'letter';
    }
  | { op: 'select_pages'; selector: PageSelector }
  | { op: 'merge_files'; donorFileIds: string[]; donorPageRanges?: Record<string, string> }
  | { op: 'insert_pdf'; donorFileId: string; atIndex: number; donorPageRange?: string }
  | { op: 'extract_pages'; selector: PageSelector; outputName?: string; outputKey?: string }
  | { op: 'split_pages'; selector: PageSelector; outputName?: string; outputKey?: string }
  | { op: 'duplicate_pages'; selector: PageSelector }
  | { op: 'rotate_pages'; selector: PageSelector; degrees: 90 | 180 | 270 }
  | { op: 'remove_pages'; selector: PageSelector }
  | {
      op: 'insert_blank_page';
      position: InsertPosition;
      size: 'match-current' | 'a4' | 'letter' | { width: number; height: number };
      count?: number;
    }
  | {
      op: 'replace_page';
      targetPage: number;
      donorFileId: string;
      donorPage: number;
    }
  | {
      op: 'reorder_pages';
      order: number[];
    }
  | {
      op: 'draw_text_on_pages';
      selector: PageSelector;
      text: string;
      x: number;
      y: number;
      fontSize: number;
      color?: string;
      opacity?: number;
      align?: 'left' | 'center' | 'right';
      fontFamily?: string;
      rotation?: number;
      pageNumberToken?: boolean;
      fileNameToken?: boolean;
      dateToken?: boolean;
    }
  | {
      op: 'header_footer_text';
      selector: PageSelector;
      zone: 'header' | 'footer';
      text: string;
      align: 'left' | 'center' | 'right';
      marginX: number;
      marginY: number;
      fontSize: number;
      color?: string;
      opacity?: number;
      excludeFirstPage?: boolean;
      excludeLastPage?: boolean;
      pageNumberToken?: boolean;
      fileNameToken?: boolean;
      dateToken?: boolean;
    }
  | {
      op: 'insert_image';
      selector: PageSelector;
      x: number;
      y: number;
      width?: number;
      height?: number;
      scale?: number;
      base64Image?: string;
      donorFileId?: string;
    }
  | {
      op: 'inject_rich_text';
      selector: PageSelector;
      x: number;
      y: number;
      width?: number;
      height?: number;
      text: string;
      fontSize: number;
      fontFamily?: string;
      fontWeight?: string;
      fontStyle?: string;
      color?: string;
      opacity?: number;
      textAlign?: 'left' | 'center' | 'right' | 'justify';
      pageNumberToken?: boolean;
      fileNameToken?: boolean;
      dateToken?: boolean;
    }
  | {
      op: 'place_rich_textbox';
      selector?: PageSelector;
      x: number;
      y: number;
      width: number;
      height?: number;
      content: string;
      representation?:'editable'|'image';
      styles: import('../callout/types').CalloutStyles;
    }
  | {
      op: 'place_professional_callout';
      selector?: PageSelector;
      callout: import('./psIsonote/professional/model').ProfessionalCalloutModel;
      width?: number; // fallback/display helper
    }
  | {
      op: 'place_isonote_batch';
      findTag?: import('./psIsonote/workflowFindTag').FindTagConfig;
      placements: Array<{
        pageNumber: number;
        callout: import('./psIsonote/professional/model').ProfessionalCalloutModel;
        mappingHash: string;
      }>;
    }
  | {
      op: 'place_table';
      selector?: PageSelector;
      x: number;
      y: number;
      width: number;
      tableData: import('../callout/types').CalloutTableData;
      representation?: 'native' | 'image' | 'editable';
    }
  | {
      op: 'adjust_image';
      selector?: PageSelector;
      x: number;
      y: number;
      width: number;
      height: number;
      opacity?: number;
      borderWidth?: number;
      borderColor?: string;
      rotation?: number;
      base64Image?: string;
      donorFileId?: string;
    }
  | {
      op: 'draw_redaction_box';
      selector: PageSelector;
      x: number;
      y: number;
      width: number;
      height: number;
      fillColor?: string;
    }
  | { op: 'conditional'; condition: MacroCondition; then: MacroStep[]; else?: MacroStep[] }
  | { op: 'apply_template_vars'; vars: Record<string, string> });

export type MacroCondition =
  | { type: 'page_count_gt'; value: number }
  | { type: 'page_count_lt'; value: number }
  | { type: 'filename_contains'; value: string }
  | { type: 'custom_var_equals'; key: string; value: string };

export interface MacroRecipe {
  id: string;
  name: string;
  dryRun?: boolean;
  /** Saved unfinished configuration; execution still uses normal per-step checks. */
  draft?: boolean;
  runtimeVariables?: Record<string,string>;
  /** Explicit policy for numeric targets after a structural step is incomplete. */
  pageTargetRecovery?: 'skip-uncertain' | 'use-current-document';
  /** Editable placement/donor recovery; legacy workflows default to visible output. */
  editableFallback?: 'visible' | 'skip';
  /** Shared native mutation execution and explicit worker recovery policy. */
  pdfMutationMode?:'worker'|'main'|'legacy';
  pdfWorkerRecovery?:'main'|'legacy';
  pdfCheckpointMode?:'incremental'|'full';
  /** Maximum consecutive byte-independent edits per recoverable checkpoint; 1 disables grouping. */
  pdfDeferredGroupSize?:number;
  steps: MacroStep[];
}

export interface MacroExecutionContext {
  workingBytes: Uint8Array;
  pageCount: number;
  selectedPages: number[];
  currentPage?: number;
  fileName: string;
  fileId?: string;
  donorFiles?: Record<string, Uint8Array>;
  now?: Date;
  options?: {
    /** Continue independent operations and retain successful mutations. */
    progressive?: boolean;
    pageTargetRecovery?: MacroRecipe['pageTargetRecovery'];
    editableFallback?: MacroRecipe['editableFallback'];
    /** Detached runs publish staged objects using the production round-trip PDF exporter. */
    __detachedWriterPublication?: boolean;
    /** Direct live Split may retain the native remainder separately from its portable editable PDF. */
    __prepareLiveSplit?:boolean;
    /** Immutable live PDF overlay snapshot used for a detached structural run. */
    __detachedSourceWriter?:import('./workflowWriterState').WorkflowWriterState;
    abortOnError?: boolean;
    rollbackOnError?: boolean;
    resourceLimits?: Partial<MacroResourceLimits>;
    abortSignal?: AbortSignal;
    /** Internal shared counter/deadline used by nested conditional steps. */
    __runtimeBudget?: MacroExecutionBudget;
    /** Measured source-coordinate table partition owned by the isolated step. */
    __flowPartition?:{selected:import('./workflowWriterState').WorkflowWriterState;remaining:import('./workflowWriterState').WorkflowWriterState};
    __dependencies?:import('./workers/dependencyExecution').WorkflowDependencyExecution;
    __pdfMutation?:import('./workers/workflowPdfExecution').WorkflowPdfExecution;
    /** Interactive and batch consumers need final bytes, not each intermediate revision. */
    compactStepResults?:boolean;
    __findOcrCache?: import('./psIsonote/workflowOcrText').WorkflowFindOcrCache;
    /** Resolve only resources referenced by the executing, expanded step. */
    __resolveStepResources?: (step: MacroStep) => Promise<{files:Record<string,Uint8Array>;warnings:string[]}>;
    /** Session-only Writer publication on a terminal table operation. */
    __writerFingerprint?:string;
    __terminalWriterTable?:boolean;
    /** Internal observer of completed atomic steps, including nested branches. */
    __onCommittedStep?: (state: import('./registry').MacroMutableState) => void;
  };
}

export interface MacroOutputFile {
  name: string;
  bytes: Uint8Array;
}

export interface MacroRunResult {
  workingBytes: Uint8Array;
  pageCount: number;
  selectedPages: number[];
  logs: string[];
  extractedOutputs: MacroOutputFile[];
}

export interface MacroDryRunOutputFile {
  name: string;
  reason: string;
  pageCount?: number;
}

export interface MacroDryRunObjectChanges {
  added: number;
  updated: number;
  deleted: number;
}

export interface MacroDryRunDiff {
  initialPageCount: number;
  finalPageCount: number;
  modifiedBytes: boolean;
  selectedPagesBefore: number[];
  selectedPagesAfter: number[];
  /** One-based current page in the structural preview (when known). */
  currentPageBefore?: number;
  currentPageAfter?: number;
  outputFiles: MacroDryRunOutputFile[];
  annotationChanges: MacroDryRunObjectChanges;
  writerChanges: MacroDryRunObjectChanges;
  warnings: string[];
  logs: string[];
}

export interface MacroDryRunReport {
  valid: boolean;
  errors: string[];
  warnings: string[];
  diff: MacroDryRunDiff;
}
