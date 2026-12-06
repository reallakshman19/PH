import { v4 as uuidv4 } from 'uuid';

import type { PdfAnnotation } from '../annotations/types';
import { useAnnotationStore } from '../annotations/store';
import type { NativeDeletionTombstone } from '../annotations/nativeIntegrity';
import type { PdfCommand } from '../commands/types';
import {
  cloneOcrPageAnchoredState,
  type OcrPageAnchoredState,
} from '../ocr/ocrPageAnchor';
import { useOcrStore } from '../ocr/ocrStore';
import { clonePageGraph } from '../pages/pageGraph';
import { useSessionStore } from '../session/store';
import type { WriterElementV2 } from '../writer-v2/types';
import { useHistoryStore } from './store';
import type {
  Transaction,
  WriterHistoryState,
} from './types';

export interface StateHistorySnapshot {
  annotations: PdfAnnotation[];
  pageCalibrations?: Transaction['before']['pageCalibrations'];
  nativeDeletionTombstones?: NativeDeletionTombstone[];
  writer: WriterHistoryState;
}

export interface RecordStateTransactionInput {
  command: PdfCommand;
  label: string;
  before: StateHistorySnapshot;
  after: StateHistorySnapshot;
}

export function writerHistoryState(input: {
  elements: WriterElementV2[];
  selectedIds: string[];
  activeId: string | null;
  documentMeta?: { mode: 'pdfOverlay' | 'blankDocument' } | null;
  documentMode?: WriterHistoryState['documentMode'];
}): WriterHistoryState {
  const documentMode=input.documentMeta?.mode??input.documentMode;
  return {
    ...(documentMode ? { documentMode } : {}),
    elements: cloneWriterElements(input.elements),
    selectedIds: [...input.selectedIds],
    activeId: input.activeId,
  };
}

export function cloneAnnotations(
  annotations: PdfAnnotation[],
): PdfAnnotation[] {
  return annotations.map((annotation) => ({
    ...annotation,
    rect: { ...annotation.rect },
    data: { ...annotation.data },
  }));
}

/** Isolate history from live objects, while sharing unchanged annotation
 * snapshots between the two sides of one transaction. Changed objects retain
 * distinct snapshots; consumers still receive independent arrays. */
export function cloneAnnotationHistoryPair(before:PdfAnnotation[],after:PdfAnnotation[]):{before:PdfAnnotation[];after:PdfAnnotation[]}{
  const snapshots=new WeakMap<PdfAnnotation,PdfAnnotation>();
  const capture=(item:PdfAnnotation)=>{
    const existing=snapshots.get(item);
    if(existing)return existing;
    const next={...item,rect:{...item.rect},data:{...item.data}};
    snapshots.set(item,next);return next;
  };
  return {before:before.map(capture),after:after.map(capture)};
}

export interface BuildStateHistoryTransactionOptions {
  transactionId?: string;
  timestamp?: number;
  session?: ReturnType<typeof useSessionStore.getState>;
}

export function buildStateHistoryTransaction(
  input: RecordStateTransactionInput,
  options: BuildStateHistoryTransactionOptions = {},
): Transaction | null {
  const session =
    options.session ?? useSessionStore.getState();

  const hasDurableRevision = Boolean(
    session.revisionStoreId
    && session.activeRevisionId,
  );

  if (
    !session.documentKey
    || (!hasDurableRevision && !session.workingBytes)
  ) {
    return null;
  }

  if (
    input.command.documentKey
    !== session.documentKey
  ) {
    return null;
  }

  const pdfBacking = hasDurableRevision
    ? {
        revision: {
          storeId:
            session.revisionStoreId as string,
          revisionId:
            session.activeRevisionId as string,
        },
        activeRevisionId:
          session.activeRevisionId,
      }
    : {
        bytes:
          session.workingBytes as Uint8Array,
        activeRevisionId:
          session.activeRevisionId,
      };

  const ocr = cloneOcrPageAnchoredState(
    currentOcrPageState(),
  );
  const { pageCalibrations } = useAnnotationStore.getState();
  const baseState = {
    ...pdfBacking,
    pageCount: session.pageCount,
    pageGraph: session.pageGraph
      ? clonePageGraph(session.pageGraph)
      : null,
    documentKey: session.documentKey,
    selectedPageIds: [
      ...session.selectedPageIds,
    ],
    selectedPages: [...session.selectedPages],
    currentPageId:
      session.viewState.currentPageId,
    currentPage: session.viewState.currentPage,
    ocr,
  };

  const annotations=cloneAnnotationHistoryPair(input.before.annotations,input.after.annotations);
  return {
    id: options.transactionId ?? uuidv4(),
    command: input.command,
    label: input.label,
    timestamp:
      options.timestamp ?? Date.now(),
    ...(input.command.groupId
      ? { groupId: input.command.groupId }
      : {}),
    before: {
      ...baseState,
      ocr: cloneOcrPageAnchoredState(ocr),
      annotations: annotations.before,
      pageCalibrations: { ...(input.before.pageCalibrations ?? pageCalibrations) },
      ...(input.before.nativeDeletionTombstones ? {
        nativeDeletionTombstones: input.before.nativeDeletionTombstones.map((item) => ({ ...item })),
      } : {}),
      writer: writerHistoryState(
        input.before.writer,
      ),
    },
    after: {
      ...baseState,
      ocr: cloneOcrPageAnchoredState(ocr),
      annotations: annotations.after,
      pageCalibrations: { ...(input.after.pageCalibrations ?? pageCalibrations) },
      ...(input.after.nativeDeletionTombstones ? {
        nativeDeletionTombstones: input.after.nativeDeletionTombstones.map((item) => ({ ...item })),
      } : {}),
      writer: writerHistoryState(
        input.after.writer,
      ),
    },
  };
}

export function recordStateTransaction(
  input: RecordStateTransactionInput,
): boolean {
  const transaction =
    buildStateHistoryTransaction(input);
  if (!transaction) return false;

  useHistoryStore.getState().push(transaction);
  return true;
}

function currentOcrPageState(): OcrPageAnchoredState {
  const ocr = useOcrStore.getState();
  return {
    documentFingerprint: ocr.documentFingerprint,
    result: ocr.result,
    corrections: ocr.corrections,
    regions: ocr.regions,
    selectedPageIndexes: ocr.selectedPageIndexes,
    reviewFocus: ocr.reviewFocus,
  };
}

function cloneWriterElements(
  elements: WriterElementV2[],
): WriterElementV2[] {
  return elements.map((element) => ({
    ...element,
    rect: { ...element.rect },
    style: { ...element.style },
  }));
}
