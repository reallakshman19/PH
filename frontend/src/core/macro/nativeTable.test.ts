import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { drawWorkflowTable, workflowTableModel } from './nativeTable';
const table={columns:[{id:'c1'},{id:'c2'}],rows:[{id:'r1',cells:[{id:'a',text:'Item'},{id:'b',text:'Status'}]},{id:'r2',cells:[{id:'c',text:'Valve'},{id:'d',text:'Reviewed'}]}],style:{fontSize:10,borderColor:'#123456'}};
describe('native Table Pro workflow output',()=>{
  it('stages a Writer table with editable cells and a usable vector fallback',async()=>{
    const doc=await PDFDocument.create();doc.addPage([400,600]);
    const result=await drawWorkflowTable(await doc.save(),table,[0],36,36,240,undefined,'test-doc');
    expect(result.writerElements).toHaveLength(1);expect(result.writerElements[0].type).toBe('tableBox');
    expect(result.writerElements[0].tableData?.rows.flatMap(row=>row.cells).map(cell=>cell.text)).toContain('Valve');
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
  });
  it('preserves source cells and emits searchable PDF text instead of an image',async()=>{
    const doc=await PDFDocument.create();doc.addPage([400,600]);
    expect(Object.values(workflowTableModel(table).table.cells).map(cell=>cell.text)).toContain('Valve');
    const result=await drawWorkflowTable(await doc.save(),table,[0],36,36,240);
    expect(result.applied).toBe(1);
    const parsed=await PDFDocument.load(result.bytes);
    const contents=parsed.getPage(0).node.Contents();
    const streams=contents instanceof PDFArray?contents.asArray().map(ref=>parsed.context.lookup(ref)):[contents];
    const text=streams.filter((s):s is PDFRawStream=>s instanceof PDFRawStream).map(s=>new TextDecoder().decode(decodePDFRawStream(s).decode())).join('\n');
    expect(text).toContain(' Tj');
    expect(text).toMatch(/<56616C7665>/i);
    expect(text).not.toMatch(/\/Image[^\s]* Do/);
  });
});
