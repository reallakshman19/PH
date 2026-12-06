import { create } from 'zustand';
import type { WriterElementV2, WriterTableCell } from '@/core/writer-v2/types';
import { captureDocumentMutationOwner, isDocumentMutationOwnerCurrent, type DocumentMutationOwner } from '@/core/session/mutationOwner';

type CellDraft = { token: string; owner: DocumentMutationOwner; elementId: string; fingerprint: string; cellId: string;
  beforeText: string; beforeRuns: string | undefined; text: string; runs: WriterTableCell['runs'] };
export const useWriterTableCellDraft = create<{ draft: CellDraft | null }>(() => ({ draft: null }));

export function previewWriterTableCell(token: string, table: WriterElementV2, cell: WriterTableCell, text: string, runs: WriterTableCell['runs']) {
  const active = useWriterTableCellDraft.getState().draft;
  if (text === cell.text && JSON.stringify(runs) === JSON.stringify(cell.runs)) {
    clearWriterTableCellDraft(token);
    return;
  }
  useWriterTableCellDraft.setState({ draft: { token, owner: active?.token === token ? active.owner : captureDocumentMutationOwner(),
    elementId: table.id, fingerprint: table.documentFingerprint, cellId: cell.id, beforeText: cell.text,
    beforeRuns: JSON.stringify(cell.runs), text, runs } });
}

export function clearWriterTableCellDraft(token: string, expected?: CellDraft | null) {
  const { draft } = useWriterTableCellDraft.getState();
  if (draft?.token === token && (expected === undefined || draft === expected)) useWriterTableCellDraft.setState({ draft: null });
}

export function withWriterTableCellDraft(element: WriterElementV2, draft: CellDraft | null): WriterElementV2 {
  const data = element.tableData;
  if (!draft || !data || element.id !== draft.elementId || element.documentFingerprint !== draft.fingerprint
    || !isDocumentMutationOwnerCurrent(draft.owner)) return element;
  const rowIndex = data.rows.findIndex(row => row.cells.some(cell => cell.id === draft.cellId));
  if (rowIndex === -1) return element;
  const row = data.rows[rowIndex];
  const index = row.cells.findIndex(cell => cell.id === draft.cellId);
  const cell = row.cells[index];
  if (cell.text !== draft.beforeText || JSON.stringify(cell.runs) !== draft.beforeRuns) return element;
  const cells = row.cells.slice(); cells[index] = { ...cell, text: draft.text, runs: draft.runs };
  const rows = data.rows.slice(); rows[rowIndex] = { ...row, cells };
  return { ...element, tableData: { ...data, rows } };
}

// Share one projection across the mounted PDF page overlays.
const flowCache = new WeakMap<WriterElementV2[], { draft: CellDraft; elements: WriterElementV2[] }>();
export function withWriterFlowCellDraft(elements: WriterElementV2[], story: WriterElementV2 | undefined, draft: CellDraft | null) {
  if (!story || !draft || draft.elementId !== story.id || !isDocumentMutationOwnerCurrent(draft.owner)) return elements;
  const cached = flowCache.get(elements);
  if (cached?.draft === draft) return cached.elements;
  const next = withWriterTableCellDraft(story, draft);
  if (next === story) return elements;
  const projected = elements.map(element => element === story ? next : element);
  flowCache.set(elements, { draft, elements: projected });
  return projected;
}
