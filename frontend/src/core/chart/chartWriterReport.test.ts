import { describe,it,expect } from 'vitest';
import { createChartWriterReport,exportChartWriterReport } from './chartWriterReport';
import { importPdfHubWriterProject } from '../writer-v2/export/projectZip';
import { newChartDraft } from './manualChart';
import { appendPastedRows } from './chartEditing';
import { planBlankWriterFlow } from '../writer-v2/export/flattenedPdfExport';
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
 it('fits full-precision numeric cells in a wide report and paginates without rewriting any values',async()=>{
  const exact='0.0000010000000000000002';
  const draft=newChartDraft();
  draft.samples=Array.from({length:101},(_,i)=>Array.from({length:5},(_,j)=>({
   id:i*5+j+1,point:{x:0,y:0},located:false,series:'Curve '+j,curveId:String(j),
   batchId:'batch',queryAxis:'x' as const,queryValue:i,overrideX:String(i),overrideY:exact,
  }))).flat();
  const {meta,element}=createChartWriterReport(draft,true);
  expect(meta.pageSetup.width).toBeGreaterThan(meta.pageSetup.height);
  const plan=await planBlankWriterFlow(meta,[element]);
  expect(plan?.pageCount).toBeGreaterThan(1);
  const ranges=plan?.fragments.flatMap(f=>f.table?[[f.table.start,f.table.end]]:[]);
  expect(ranges?.flatMap(([start,end])=>element.tableData!.rows.slice(start,end))).toEqual(element.tableData!.rows);
  expect(element.tableData?.rows.every(row=>row.cells.slice(1).every(cell=>cell.text===exact))).toBe(true);
 });
 it('retains an empty editable table without requesting auto-flow',()=>{
  const {element}=createChartWriterReport(newChartDraft());expect(element.flowToPages).toBe(false);expect(element.tableData?.rows).toEqual([]);
 });
});
