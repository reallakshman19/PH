/** DocSpace host boundary. The package is independent; this file is installed under
 * frontend/src/core/writer-v2/table-pro/. No additional document store. */
import type { WriterElementV2 } from '../types';
import { readPdfFlowPageBasis, type PdfFlowPageBasis } from '../export/pdfFlowPageBasis';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import {
  readWriterTable, layoutInPoints, preparePdfTable, pdfLibSink, wrapPdfLibFont,
  flowWithContinuation, renderPdfFragment, type Table, type TableRegion,
  type PointFontMetrics, type TextRun, type WrappedPdfLibFont,
} from '../../../../packages/table-pro/src/index.js';
type PDFPage = import('pdf-lib').PDFPage;
type PDFFont = import('pdf-lib').PDFFont;

/** Existing Writer tables remain authoritative until all legacy consumers are switched.
 * Canonical data is accepted by this adapter, but not written into the existing store here. */
export type TableProWriterElement = WriterElementV2 & { tableProData?: Table };
export function getWriterTableProModel(element: TableProWriterElement): Table {
  if (element.tableProData) return readWriterTable(element).table;
  if (!element.tableData) throw new Error('Table element has no table data');
  // Supply the host element defaults before importing the table's own overrides.
  return readWriterTable({ ...element, tableData: { ...element.tableData, defaultCellStyle: {
    fontFamily: element.style.fontFamily, fontSize: element.style.fontSize ?? 9,
    textColor: element.style.textColor, padding: element.style.padding ?? 4,
    ...element.tableData.defaultCellStyle,
  } } }).table;
}
export function resolveWriterTableProLayout(element: TableProWriterElement, metrics?: PointFontMetrics) {
  return layoutInPoints(getWriterTableProModel(element), { widthPt: element.rect.width, mode: 'page', metrics });
}
export type ResolveWriterFont = (style: TextRun) => Promise<PDFFont>;
const fontKey = (r: TextRun) => JSON.stringify([r.fontFamily ?? '', !!r.bold, !!r.italic]);
/** Fonts are resolved before layout. The resulting registry is shared by measurement
 * and rendering. The caller uses DocSpace's normal or archival font resolver. */
export async function prepareWriterTableProPdf(element: TableProWriterElement, regions: readonly TableRegion[], resolveFont: ResolveWriterFont, nextRegion: (i: number) => TableRegion | null = () => null) {
  const table = getWriterTableProModel(element), fonts = new Map<string, WrappedPdfLibFont<PDFFont>>();
  for (const cell of Object.values(table.cells)) {
    for (const run of cell.runs?.length ? cell.runs : [{ text: cell.text }]) {
      const style = { bold: cell.style?.bold ?? false, ...cell.style?.textStyle, ...run };
      const key = fontKey(style);
      if (!fonts.has(key)) fonts.set(key, wrapPdfLibFont(await resolveFont(style)));
    }
  }
  const registry = { resolve: (run: TextRun) => {
    const font = fonts.get(fontKey(run));
    if (!font) throw new Error('Font was not prepared for table layout');
    return font;
  } };
  const layout = preparePdfTable(table, element.rect.width, registry);
  const flow = flowWithContinuation(layout, regions, nextRegion);
  return { table, layout, flow, async draw(pageById: (id: string) => PDFPage | undefined) {
    const lib = await pdfLib();
    // Resolve all destinations before painting; callers can supply continuation pages.
    const pages = flow.fragments.map(f => pageById(f.region.pageId));
    if (flow.remainingFromPt !== null || pages.some(p => !p)) return { drawn: false, remainingFromPt: flow.remainingFromPt, warnings: [...flow.warnings, 'Remaining table content can be placed on continuation pages; editable model retained.'] };
    flow.fragments.forEach((f, i) => renderPdfFragment(f, registry, pdfLibSink<PDFFont,ReturnType<typeof lib.rgb>,ReturnType<typeof lib.degrees>>(pages[i]!, lib)));
    return { drawn: true, remainingFromPt: null, warnings: flow.warnings };
  } };
}
export async function writerTableRegion(page: PDFPage, pageId: string, pageIndex: number, rect: TableRegion['rect']): Promise<TableRegion> {
  const basis: PdfFlowPageBasis = await readPdfFlowPageBasis(page);
  // readPdfFlowPageBasis validates the four orthogonal rotations.
  return { pageId, pageIndex, rect, basis: { ...basis, rotation: basis.rotation as 0 | 90 | 180 | 270 } };
}
