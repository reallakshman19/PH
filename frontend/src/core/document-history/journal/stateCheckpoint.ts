import type { PdfAnnotation } from '@/core/annotations/types';
import type { OcrPageAnchoredState } from '@/core/ocr/ocrPageAnchor';
import type { PageGraph, PageId, PageNode } from '@/core/pages/types';
import type {
  HistoryState,
  WriterHistoryState,
} from '../types';

export const HISTORY_STATE_CHECKPOINT_SCHEMA_VERSION = 1 as const;
export const HISTORY_RECOVERY_CHECKPOINT_SCHEMA_VERSION = 2 as const;

export interface HistoryStateCheckpointPayloadV1 {
  schemaVersion: typeof HISTORY_STATE_CHECKPOINT_SCHEMA_VERSION;
  annotations: PdfAnnotation[];
  writer: WriterHistoryState;
}

export interface HistoryStateCheckpointPayloadV2 {
  schemaVersion: typeof HISTORY_RECOVERY_CHECKPOINT_SCHEMA_VERSION;
  pageCount: number;
  pageGraph: PageGraph<PageNode> | null;
  documentKey: string;
  selectedPageIds: PageId[];
  selectedPages: number[];
  currentPageId: PageId | null;
  currentPage: number;
  annotations: PdfAnnotation[];
  pageCalibrations?: HistoryState['pageCalibrations'];
  writer: WriterHistoryState;
  ocr: OcrPageAnchoredState;
  engineering?:HistoryState['engineering'];
}

export type HistoryStateCheckpointPayload =
  | HistoryStateCheckpointPayloadV1
  | HistoryStateCheckpointPayloadV2;

const DATA_URI_PATTERN = /data:[^,\s]*,/i;
const FORBIDDEN_RECOVERY_BACKING_KEYS = [
  'bytes',
  'workingBytes',
  'originalBytes',
  'revision',
  'activeRevisionId',
] as const;

/** Build the structured checkpoint from an immutable revision-bound model,
 * never from PDF bytes. This projection is also the worker message contract. */
export type HistoryCheckpointInput = Pick<HistoryState,'documentKey'|'writer'|'ocr'|'pageCount'|'pageGraph'|'selectedPageIds'|'selectedPages'|'currentPageId'|'currentPage'|'annotations'|'pageCalibrations'|'engineering'>;
export function projectHistoryCheckpointInput(input:HistoryState):HistoryCheckpointInput{
  return {documentKey:input.documentKey,writer:input.writer,ocr:input.ocr,pageCount:input.pageCount,pageGraph:input.pageGraph,
    selectedPageIds:input.selectedPageIds,selectedPages:input.selectedPages,currentPageId:input.currentPageId,currentPage:input.currentPage,
    annotations:input.annotations,pageCalibrations:input.pageCalibrations,engineering:input.engineering};
}
export function createHistoryStateCheckpointPayload(
  input: HistoryState|HistoryCheckpointInput,
): HistoryStateCheckpointPayloadV2 {
  if (!input.documentKey || input.documentKey.trim().length === 0) {
    throw new Error(
      'History recovery checkpoint requires a document key.',
    );
  }
  if (!input.writer) {
    throw new Error(
      'History recovery checkpoint requires Writer state.',
    );
  }
  if (!input.ocr) {
    throw new Error(
      'History recovery checkpoint requires OCR page-anchored state.',
    );
  }

  const payload: HistoryStateCheckpointPayloadV2 = {
    schemaVersion:
      HISTORY_RECOVERY_CHECKPOINT_SCHEMA_VERSION,
    pageCount: input.pageCount,
    pageGraph: omitUndefinedObjectProperties(input.pageGraph) as PageGraph<PageNode> | null,
    documentKey: input.documentKey,
    selectedPageIds: input.selectedPageIds,
    selectedPages: input.selectedPages,
    currentPageId: input.currentPageId,
    currentPage: input.currentPage,
    // Optional object properties are absent in the JSON checkpoint schema.
    // Preserve the strict validator for arrays, binary data, cycles and other
    // unsupported values; normalize only ordinary object property absence.
    annotations: omitUndefinedObjectProperties(input.annotations) as PdfAnnotation[],
    ...(input.pageCalibrations ? { pageCalibrations: input.pageCalibrations } : {}),
    ...(input.engineering!==undefined?{engineering:omitUndefinedObjectProperties(input.engineering) as HistoryState['engineering']}:{}),
    writer: omitUndefinedObjectProperties(input.writer) as WriterHistoryState,
    ocr: omitUndefinedObjectProperties(
      input.ocr,
    ) as OcrPageAnchoredState,
  };

  assertHistoryStateCheckpointPayload(payload);
  return cloneHistoryStateCheckpointPayload(
    payload,
  ) as HistoryStateCheckpointPayloadV2;
}

const immutableCheckpoints=new WeakSet<HistoryStateCheckpointPayload>();
export function isImmutableHistoryCheckpoint(payload:HistoryStateCheckpointPayload):boolean{return immutableCheckpoints.has(payload);}
/** Only a validated, recursively frozen owned JSON snapshot is reusable. */
export function snapshotHistoryCheckpoint(payload:HistoryStateCheckpointPayload):HistoryStateCheckpointPayload{
  if(immutableCheckpoints.has(payload))return payload;
  const snapshot=cloneHistoryStateCheckpointPayload(payload);
  const freeze=(value:unknown):void=>{if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}};
  freeze(snapshot);
  immutableCheckpoints.add(snapshot);
  return snapshot;
}
export function assertHistoryStateCheckpointPayload(
  payload: HistoryStateCheckpointPayload,
): void {
  if(immutableCheckpoints.has(payload))return;
  if (
    payload.schemaVersion
    === HISTORY_STATE_CHECKPOINT_SCHEMA_VERSION
  ) {
    assertV1Payload(payload);
  } else if (
    payload.schemaVersion
    === HISTORY_RECOVERY_CHECKPOINT_SCHEMA_VERSION
  ) {
    assertV2Payload(payload);
  } else {
    throw new Error(
      `Unsupported history state checkpoint schema version: ${(payload as { schemaVersion?: unknown }).schemaVersion}`,
    );
  }

  assertCloneSafeStructuredState(
    payload,
    'stateCheckpoint',
    new WeakSet<object>(),
  );
}

export function cloneHistoryStateCheckpointPayload(
  payload: HistoryStateCheckpointPayload,
): HistoryStateCheckpointPayload {
  assertHistoryStateCheckpointPayload(payload);
  return JSON.parse(
    JSON.stringify(payload),
  ) as HistoryStateCheckpointPayload;
}

function assertV1Payload(
  payload: HistoryStateCheckpointPayloadV1,
): void {
  assertAnnotationAndWriterState(payload);
}

function assertV2Payload(
  payload: HistoryStateCheckpointPayloadV2,
): void {
  const record =
    payload as unknown as Record<string, unknown>;
  for (const key of FORBIDDEN_RECOVERY_BACKING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      throw new Error(
        `History recovery checkpoint must not embed PDF/revision backing field ${key}.`,
      );
    }
  }

  if (
    !Number.isInteger(payload.pageCount)
    || payload.pageCount < 1
  ) {
    throw new Error(
      'History recovery checkpoint pageCount must be a positive integer.',
    );
  }
  if (
    payload.pageGraph !== null
    && (
      !payload.pageGraph
      || !Array.isArray(payload.pageGraph.pages)
    )
  ) {
    throw new Error(
      'History recovery checkpoint PageGraph is malformed.',
    );
  }
  if (
    payload.pageGraph
    && payload.pageGraph.pages.length !== payload.pageCount
  ) {
    throw new Error(
      'History recovery checkpoint PageGraph count must match pageCount.',
    );
  }
  if (
    typeof payload.documentKey !== 'string'
    || payload.documentKey.trim().length === 0
  ) {
    throw new Error(
      'History recovery checkpoint documentKey must be non-empty.',
    );
  }
  if (
    !Array.isArray(payload.selectedPageIds)
    || payload.selectedPageIds.some(
      (pageId) =>
        typeof pageId !== 'string'
        || pageId.length === 0,
    )
  ) {
    throw new Error(
      'History recovery checkpoint selectedPageIds must be an array of stable page ids.',
    );
  }
  if (
    !Array.isArray(payload.selectedPages)
    || payload.selectedPages.some(
      (pageNumber) =>
        !Number.isInteger(pageNumber)
        || pageNumber < 1
        || pageNumber > payload.pageCount,
    )
  ) {
    throw new Error(
      'History recovery checkpoint selectedPages must contain valid one-based page numbers.',
    );
  }
  if (
    payload.currentPageId !== null
    && (
      typeof payload.currentPageId !== 'string'
      || payload.currentPageId.length === 0
    )
  ) {
    throw new Error(
      'History recovery checkpoint currentPageId must be null or a stable page id.',
    );
  }
  if (
    !Number.isInteger(payload.currentPage)
    || payload.currentPage < 1
    || payload.currentPage > payload.pageCount
  ) {
    throw new Error(
      'History recovery checkpoint currentPage must be a valid one-based page number.',
    );
  }

  assertAnnotationAndWriterState(payload);

  if (
    !payload.ocr
    || !Array.isArray(payload.ocr.corrections)
    || !Array.isArray(payload.ocr.regions)
    || !Array.isArray(payload.ocr.selectedPageIndexes)
  ) {
    throw new Error(
      'History recovery checkpoint OCR state is malformed.',
    );
  }
}

function assertAnnotationAndWriterState(
  payload: Pick<
    HistoryStateCheckpointPayloadV1,
    'annotations' | 'writer'
  >,
): void {
  if (!Array.isArray(payload.annotations)) {
    throw new Error(
      'History state checkpoint annotations must be an array.',
    );
  }
  if (
    !payload.writer
    || !Array.isArray(payload.writer.elements)
    || !Array.isArray(payload.writer.selectedIds)
  ) {
    throw new Error(
      'History state checkpoint Writer state is malformed.',
    );
  }
}

function omitUndefinedObjectProperties(
  value: unknown,
  seen = new WeakMap<object, object>(),
): unknown {
  if (
    value === null
    || typeof value !== 'object'
  ) {
    return value;
  }

  const objectValue = value as object;
  if (
    objectValue instanceof ArrayBuffer
    || ArrayBuffer.isView(objectValue)
    || (
      typeof Blob !== 'undefined'
      && objectValue instanceof Blob
    )
    || Object.getOwnPropertySymbols(objectValue).length > 0
  ) {
    return value;
  }

  const prototype = Object.getPrototypeOf(objectValue);
  if (
    !Array.isArray(objectValue)
    && prototype !== Object.prototype
    && prototype !== null
  ) {
    return value;
  }

  const existing = seen.get(objectValue);
  if (existing) return existing;

  if (Array.isArray(objectValue)) {
    const clone: unknown[] = [];
    seen.set(objectValue, clone);
    for (const child of objectValue) {
      clone.push(
        child === undefined
          ? child
          : omitUndefinedObjectProperties(
              child,
              seen,
            ),
      );
    }
    return clone;
  }

  // Preserve own JSON keys such as __proto__ as data, never as setters.
  const clone: Record<string, unknown> = Object.create(null);
  seen.set(objectValue, clone);
  for (const [key, child] of Object.entries(
    objectValue as Record<string, unknown>,
  )) {
    if (child === undefined) continue;
    clone[key] = omitUndefinedObjectProperties(
      child,
      seen,
    );
  }
  return clone;
}

function assertCloneSafeStructuredState(
  value: unknown,
  path: string,
  seen: WeakSet<object>,
): void {
  if (value === null) return;

  switch (typeof value) {
    case 'string':
      if (DATA_URI_PATTERN.test(value)) {
        throw new Error(
          `History state checkpoint contains an inline data URI at ${path}.`,
        );
      }
      return;

    case 'number':
      if (!Number.isFinite(value)) {
        throw new Error(
          `History state checkpoint contains a non-finite number at ${path}.`,
        );
      }
      return;

    case 'boolean':
      return;

    case 'undefined':
    case 'function':
    case 'symbol':
    case 'bigint':
      throw new Error(
        `History state checkpoint contains unsupported ${typeof value} at ${path}.`,
      );

    case 'object':
      break;

    default:
      throw new Error(
        `History state checkpoint contains unsupported value at ${path}.`,
      );
  }

  const objectValue = value as object;

  if (
    objectValue instanceof ArrayBuffer
    || ArrayBuffer.isView(objectValue)
  ) {
    throw new Error(
      `History state checkpoint contains binary typed data at ${path}.`,
    );
  }

  if (
    typeof Blob !== 'undefined'
    && objectValue instanceof Blob
  ) {
    throw new Error(
      `History state checkpoint contains Blob/File binary data at ${path}.`,
    );
  }

  if (seen.has(objectValue)) {
    throw new Error(
      `History state checkpoint contains a cycle at ${path}.`,
    );
  }
  seen.add(objectValue);

  if (Array.isArray(objectValue)) {
    for (
      let index = 0;
      index < objectValue.length;
      index += 1
    ) {
      assertCloneSafeStructuredState(
        objectValue[index],
        `${path}[${index}]`,
        seen,
      );
    }
    seen.delete(objectValue);
    return;
  }

  const prototype =
    Object.getPrototypeOf(objectValue);
  if (
    prototype !== Object.prototype
    && prototype !== null
  ) {
    const name =
      objectValue.constructor?.name
      ?? 'object';
    throw new Error(
      `History state checkpoint contains non-plain object ${name} at ${path}.`,
    );
  }

  if (Object.getOwnPropertySymbols(objectValue).length > 0) {
    throw new Error(
      `History state checkpoint contains symbol-keyed data at ${path}.`,
    );
  }

  for (const [key, child] of Object.entries(
    objectValue as Record<string, unknown>,
  )) {
    assertCloneSafeStructuredState(
      child,
      `${path}.${key}`,
      seen,
    );
  }

  seen.delete(objectValue);
}
