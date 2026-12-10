import { recoverOcrTableForInsertion } from '../ocr/ocrTableFallback';
import { importOcrTable } from '../ocr/ocrTableImport';
import type { SelectBoxCopyResult } from './types';
import { fromIndexedTable } from '../../../packages/table-pro/src/reconstruction.js';
import { toWriterV2, ptToPx } from '../../../packages/table-pro/src/writer-adapter.js';
import { rowItemSeparator } from './textGrouping';
import { tableRowsForCsv } from '../writer-v2/table-pro/tableCsv';
import type { WriterTableData } from '@/core/writer-v2/types';
import type {
  SelectBoxTableResult,
  SelectBoxTextItem,
  SelectBoxTextRow,
} from './types';

export function reconstructTableFromRows(
  rows: SelectBoxTextRow[],
): SelectBoxTableResult | null {
  // Ordinary word spacing must not turn prose into a table. Coalesce nearby
  // text fragments first, then require column starts supported by distinct rows.
  const groups = rows.map(row => groupCellRuns(row.items));
  if (groups.filter(row => row.length >= 2).length < 2) return null;
  const starts = inferColumnStarts(groups);
  if (starts.length < 2 || starts.length > 50) return null;
  const tolerance = 12;
  const tableRows = [];
  for (const [rowIndex, runs] of groups.entries()) {
    const cells = starts.map((_, colIndex) => ({ id: `cell-${rowIndex + 1}-${colIndex + 1}`, text: '' }));
    for (const run of runs) {
      const colIndex = starts.findIndex(start => Math.abs(run.x - start) <= tolerance);
      if (colIndex < 0 || cells[colIndex].text) return null; // no guessing a cell for an unmatched/ambiguous run
      cells[colIndex].text = run.text;
    }
    tableRows.push({ id: `row-${rowIndex + 1}`, cells });
  }
  const filledCells = tableRows.flatMap((row) => row.cells).filter((cell) => cell.text).length;
  const totalCells = tableRows.length * starts.length;
  const filledRatio = totalCells === 0 ? 0 : filledCells / totalCells;
  const multiCellRows = tableRows.filter((row) => row.cells.filter((cell) => cell.text).length >= 2).length;
  const confidence = clamp(
    filledRatio * 0.55 +
      Math.min(1, multiCellRows / Math.max(1, rows.length)) * 0.35 +
      Math.min(1, starts.length / 4) * 0.10,
    0,
    1,
  );

  if (confidence < 0.55) return null;

  // Detection remains conservative for automatic text/table classification.
  // Once a table is detected, use the same physical-cell ownership kernel as
  // OCR and HTML imports. Preserve measured column spacing and row heights.
  const lastWidth=rows.flatMap(row=>row.items).reduce((n,item)=>Math.max(n,item.x+item.width),starts.at(-1)!+24)-starts.at(-1)!;
  const widths=starts.map((start,index)=>ptToPx(index+1<starts.length?starts[index+1]-start:lastWidth));
  const model=fromIndexedTable({rows:tableRows.length,columns:starts.length,columnWidths:widths,
    rowHeights:rows.map(row=>ptToPx(row.height)),cells:tableRows.flatMap((row,r)=>row.cells.map((cell,c)=>({row:r,column:c,text:cell.text})))}).table;
  const tableData:WriterTableData=toWriterV2(model).data;

  return {
    confidence,
    tableData,
    html: tableDataToHtml(tableData),
    tsv: tableDataToTsv(tableData),
  };
}

/** A captured table has a synthetic header only when explicitly authored.
 * Column IDs are schema identity, never extracted text. Do not change the
 * legacy Writer default for unrelated authored tables. */
export function normalizeSelectBoxTableData(data:WriterTableData):WriterTableData {
 const hasHeaderRow=data.hasHeaderRow===true;
 return {...data,hasHeaderRow,columns:data.columns.map(c=>({...c,...(hasHeaderRow?{label:c.label??''}:{})}))};
}

export function tableDataToHtml(tableData:WriterTableData):string{
 const header=tableData.hasHeaderRow===true?'<thead><tr>'+tableData.columns.map(c=>'<th>'+escapeHtml(c.label??'')+'</th>').join('')+'</tr></thead>':'';
 const rows=tableData.rows.map(row=>'<tr>'+row.cells.filter(cell=>!cell.mergedInto).map(cell=>{
  const rs=cell.rowSpan&&cell.rowSpan>1?' rowspan="'+cell.rowSpan+'"':'';
  const cs=cell.colSpan&&cell.colSpan>1?' colspan="'+cell.colSpan+'"':'';
  const escape=(s:string)=>escapeHtml(s).replaceAll('\n','<br>');
  const content=cell.runs?.length&&cell.runs.map(r=>r.text).join('')===cell.text?cell.runs.map(r=>r.script==='super'?'<sup>'+escape(r.text)+'</sup>':r.script==='sub'?'<sub>'+escape(r.text)+'</sub>':escape(r.text)).join(''):escape(cell.text);
  return '<td'+rs+cs+'>'+content+'</td>';
 }).join('')+'</tr>').join('');
 return '<table>'+header+'<tbody>'+rows+'</tbody></table>';
}

export function tableDataToTsv(tableData: WriterTableData): string {
  return tableRowsForCsv(normalizeSelectBoxTableData(tableData)).map(row=>row.map(cell=>cell??'').join('\t')).join('\n');
}

function groupCellRuns(items: SelectBoxTextItem[]): Array<{ x: number; text: string }> {
  const sorted = items.slice().sort((a, b) => a.x - b.x);
  const runs: Array<{ x: number; text: string }> = [];
  for (const [index, item] of sorted.entries()) {
    const previous = sorted[index - 1];
    const last = runs.at(-1);
    // A column gap must exceed normal space by a material margin.
    if (previous && last && item.x - (previous.x + previous.width) <= Math.max(12, Math.max(item.fontSize, previous.fontSize) * 1.5)) {
      last.text += rowItemSeparator(sorted, index) + item.text;
    } else runs.push({ x: item.x, text: item.text });
  }
  return runs;
}
function inferColumnStarts(rows: Array<Array<{ x: number; text: string }>>): number[] {
  const clusters: Array<Array<{ x: number; row: number }>> = [];
  const starts = rows.flatMap((runs, row) => runs.map(run => ({ x: run.x, row }))).sort((a, b) => a.x - b.x);
  for (const start of starts) {
    const cluster = clusters.find(candidate => Math.abs(average(candidate.map(item => item.x)) - start.x) <= 12);
    if (cluster) cluster.push(start); else clusters.push([start]);
  }
  return clusters.filter(cluster => new Set(cluster.map(item => item.row)).size >= 2)
    .map(cluster => average(cluster.map(item => item.x))).sort((a, b) => a - b);
}
function average(values: number[]): number { return values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length); }

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}
/** Explicit table mode is not automatic classification. Keep the existing
 * Select Box result if detected; otherwise reuse the existing OCR word
 * detector and its editable-text/blank fallback. No new recognition occurs. */
export function explicitSelectBoxTable(result: SelectBoxCopyResult): SelectBoxTableResult {
  if (result.table) return result.table;
  // The Select Box extractor has already normalized full text runs into
  // unrotated top-left reading coordinates. The identity affine tells the
  // existing OCR detector to use that same axis convention.
  const width=Math.max(1,result.pdfRect.width), height=Math.max(1,result.pdfRect.height);
  const left=result.items.reduce((n,v)=>Math.min(n,v.x),Infinity);
  const top=result.items.reduce((n,v)=>Math.min(n,v.y),Infinity);
  const words=result.items.map(v=>({
    id:v.id,text:v.text,normalizedText:v.text,pageIndex:result.pageIndex,confidence:1,
    bbox:{x:v.x-left,y:v.y-top,width:v.width,height:v.height},
  }));
  const right=words.reduce((n,v)=>Math.max(n,v.bbox.x+v.bbox.width),width);
  const bottom=words.reduce((n,v)=>Math.max(n,v.bbox.y+v.bbox.height),height);
  const recovered=recoverOcrTableForInsertion({id:'select-box-table',pageIndex:result.pageIndex,
    rect:{x:0,y:0,width:right,height:bottom},words,viewportTransform:[1,0,0,1,0,0],text:result.plainText});
  // Retain original line breaks if the detector did not recover a grid.
  if(recovered.block.rows.length===1&&recovered.block.rows[0].cells.length===1&&result.plainText.trim()){
    recovered.block.rows[0].cells[0].text=result.plainText;
  }
  const tableData=importOcrTable(recovered.block).data;
  return {confidence:0,tableData,html:tableDataToHtml(tableData),tsv:tableDataToTsv(tableData)};
}
