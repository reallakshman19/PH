import { describe, expect, it } from 'vitest';
import type { OcrDocumentResult, OcrPageResult, OcrTableBlock } from '../types';
import { selectOcrReviewTable } from '../selectOcrReviewTable';

const page = (index: number, id: string, value: string): OcrPageResult => ({
  pageNumber: index + 1, pageIndex: index, status: 'success',
  blocks: [{ id, type: 'table', rect: { x: 10, y: 20, width: 100, height: 30 },
    rows: [{ id: id + '-row', cells: [{ id: id + '-cell', text: value, confidence: 1,
      bbox: { x: 10, y: 20, width: 100, height: 30 } }] }] } satisfies OcrTableBlock],
});
const result = (pages: OcrPageResult[]): OcrDocumentResult => ({
  documentFingerprint: 'document', createdAt: '2026-12-10', engineId: 'native',
  profileId: 'table', diagnostics: [], pages,
});
describe('document OCR table source ownership', () => {
  it('keeps the first selected page despite reordered completion and omitted block index', () => {
    const source = result([page(8, 'later', '900'), page(4, 'first', '500')]);
    const table = selectOcrReviewTable(source, [4, 8]);
    expect(table?.pageIndex).toBe(4);
    expect(table?.rows[0].cells[0].text).toBe('500');
    expect(source.pages[1].blocks[0].pageIndex).toBeUndefined();
  });
  it('uses physical legacy page number rather than array position or stale block index', () => {
    const legacy = page(6, 'legacy', '42');
    delete legacy.pageIndex;
    legacy.blocks[0].pageIndex = 0;
    expect(selectOcrReviewTable(result([legacy]), [6])?.pageIndex).toBe(6);
  });
  it('does not move a later table to an empty selected sheet', () => {
    const empty = { ...page(2, 'empty', ''), blocks: [] };
    expect(selectOcrReviewTable(result([empty, page(7, 'actual', '17')]), [2, 7])?.pageIndex).toBe(7);
  });
  it('prefers the captured run scope over a later viewport selection', () => {
    const source = result([page(4, 'first', '500'), page(8, 'later', '900')]);
    source.coverage = { schemaVersion: 1, documentFingerprint: source.documentFingerprint,
      scope: 'selected', requestedPageIndexes: [4, 8], verified: true, outcomes: [],
      counts: { requested: 2, completed: 2, blank: 0, failed: 0, timedOut: 0, cancelled: 0, pending: 0, incomplete: 0, usable: 2 },
      terminalState: 'completed' };
    expect(selectOcrReviewTable(source, [8])?.pageIndex).toBe(4);
  });
});
