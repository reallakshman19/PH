import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { getWriterTableProModel, prepareWriterTableProPdf, writerTableRegion } from './writerTableProIntegration';
import type { WriterElementV2 } from '../types';
const element: WriterElementV2 = {
  id: 'writer-table', type: 'tableBox', documentFingerprint: 'fixture', pageIndex: 0,
  rect: { x: 30, y: 40, width: 200, height: 100 }, createdAt: '2026-12-04', updatedAt: '2026-12-04', locked: false, hidden: false,
  style: { zIndex: 1, fontSize: 9 }, tableData: {
    columns: [{ id: 'line', label: 'Line', width: 100 }, { id: 'size', label: 'Size', width: 100 }],
    rows: [{ id: 'r1', cells: [{ id: 'a', text: 'P-101' }, { id: 'b', text: '150' }] }],
  },
};
describe('independent Table Pro host integration', () => {
  it('keeps the host identity and legacy input, and produces real PDF vector content', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([400, 600]);
    page.setRotation(degrees(90));
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const region = await writerTableRegion(page, 'page-1', 0, { x: 30, y: 40, width: 200, height: 100 });
    const model = getWriterTableProModel(element);
    expect(model.id).toBe(element.id);
    expect(model.cells.a.text).toBe('P-101');
    expect(model.rows[1].id).toBe('r1');
    const result = await prepareWriterTableProPdf(element, [region], async () => font);
    expect(result.flow.remainingFromPt).toBeNull();
    expect((await result.draw(id => id === 'page-1' ? page : undefined)).drawn).toBe(true);
    const bytes = await pdf.save();
    const reopened = await PDFDocument.load(bytes);
    expect(reopened.getPageCount()).toBe(1);
    expect(reopened.getPage(0).getRotation().angle).toBe(90);
    expect(element.tableData?.rows[0].cells[0].text).toBe('P-101');
  });
});
