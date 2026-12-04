import { describe,it,expect } from 'vitest';
import JSZip from 'jszip';
import { newChartDraft } from './manualChart';
import { decodeChartDraft,readChartJson } from './chartCodec';
import { appendPastedRows } from './chartEditing';
import { chartMatrix,chartWriterTable,chartXlsx } from './chartExports';
describe('chart persistence and exports',()=>{
 it('round trips partial and dual-axis data without review requirements',()=>{const d=appendPastedRows(newChartDraft(),'1\t\n\t20','A','right');expect(readChartJson(JSON.stringify({version:1,draft:d}))).toEqual(d);});
 it('rejects malformed JSON without affecting existing data',()=>{expect(readChartJson('{')).toBeNull();expect(decodeChartDraft({samples:[null]})).toBeNull();});
 it('creates an editable native Writer table with blank cells',()=>{const d=appendPastedRows(newChartDraft(),'1\t','A','left');const table=chartWriterTable(d,400);expect(table.columns.map(c=>c.label)).toEqual(['Series','X','Y','Method']);expect(table.rows[0].cells.map(c=>c.text)).toEqual(['A','1','','manual']);});
 it('maintains numeric types in the export matrix',()=>{const d=appendPastedRows(newChartDraft(),'1\t2','A','left');expect(chartMatrix(d).rows[0]).toEqual(['A',1,2,'manual']);});
 it('creates XLSX with numeric cells and safe inline strings',async()=>{const d=appendPastedRows(newChartDraft(),'1\t2','=A&B','left');const blob=await chartXlsx(d);const zip=await JSZip.loadAsync(await blob.arrayBuffer());const sheet=await zip.file('xl/worksheets/sheet1.xml')!.async('string');expect(sheet).toContain('<c r="B2"><v>1</v></c>');expect(sheet).toContain('=A&amp;B');expect(sheet).not.toContain('<f>');});
});
