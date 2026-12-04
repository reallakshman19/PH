import { describe,it,expect } from 'vitest';
import { createChartWriterReport,exportChartWriterReport } from './chartWriterReport';
import { importPdfHubWriterProject } from '../writer-v2/export/projectZip';
import { newChartDraft } from './manualChart';
import { appendPastedRows } from './chartEditing';
import { allocateWriterTableFrames,getWriterTableFlowGroups } from '../writer-v2/export/writerTableFlowAllocator';
describe('chart Writer report',()=>{
 it('preserves every row in an editable paginated report independent of the source PDF',async()=>{
  const draft=appendPastedRows(newChartDraft(),Array.from({length:100},(_,i)=>i+'\t'+(i%2?i*2:'')).join('\n'),'A','left');
  const {meta,element}=createChartWriterReport(draft);
  expect(meta.mode).toBe('blankDocument');expect(element.pageId).toBeUndefined();expect(element.flowToPages).toBe(true);
  const table=element.tableData!;
  const frames=allocateWriterTableFrames(getWriterTableFlowGroups(table),table.rows.map(()=>22),22,element.rect.height,element.rect.height);
  expect(frames.length).toBeGreaterThan(1);expect(frames.flatMap(f=>table.rows.slice(f.start,f.end))).toEqual(table.rows);
  const imported=await importPdfHubWriterProject(await exportChartWriterReport(draft));
  expect(imported.originalPdfBytes.length).toBe(0);expect(imported.elements[0].tableData).toEqual(table);
  expect(imported.elements[0].flowToPages).toBe(true);expect(imported.elements[0].tableData?.rows[0].cells[2].text).toBe('');
 });
 it('retains an empty editable table without requesting auto-flow',()=>{
  const {element}=createChartWriterReport(newChartDraft());expect(element.flowToPages).toBe(false);expect(element.tableData?.rows).toEqual([]);
 });
});
