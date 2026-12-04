import { exportRoundTripWriterPdf } from '../export/roundTripPdfExport';
import { extractWriterProjectFromPdf } from '../export/roundTripPdfImport';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { Document, Packer } from 'docx';
import JSZip from 'jszip';
import type { WriterElementV2 } from '../types';
import { layoutWriterCellText } from './writerTableRichText';
import { updateWriterTableCellText } from './writerTableStyleActions';
import { mergeWriterTableCells, splitWriterTableCell } from './writerTableStructureActions';
import { createRectangularTableSelection } from './writerTableSelection';
import { getWriterTableProModel } from './writerTableProIntegration';
import { exportPdfHubWriterProject, importPdfHubWriterProject } from '../export/projectZip';
import { tableDataToPortableBlock } from '../export/docx/tableDataToPortableBlocks';
import { renderTableBlock } from '../export/docx/renderTableBlock';
import { exportFlattenedWriterPdf } from '../export/flattenedPdfExport';

function fixture(): WriterElementV2 {
  return { id:'table',type:'tableBox',documentFingerprint:'doc',pageIndex:0,
    rect:{x:20,y:40,width:180,height:36},style:{zIndex:0,fontSize:10,fontFamily:'Helvetica'},
    createdAt:'2026-12-04',updatedAt:'2026-12-04',hidden:false,locked:false,
    tableData:{hasHeaderRow:false,columns:[{id:'a',width:90},{id:'b',width:90}],rows:[{id:'r',cells:[
      {id:'a1',text:'Area 2',runs:[{text:'Area ',bold:true},{text:'2',script:'super'}]},
      {id:'b1',text:'Load',runs:[{text:'Load',italic:true}]},
    ]}]} };
}

describe('Writer Table Pro rich cell content', () => {
  it('keeps the complete content in a constrained frame and computes natural flow height',()=>{
    const text='Long description with engineering values\n'+ 'ABC0123456789 '.repeat(15);
    const runs=[{text:'Long description',bold:true},{text:text.slice(16),italic:true}];
    // Literal source text is authoritative; use an exact run boundary.
    runs[1].text=text.slice(runs[0].text.length);
    const natural=layoutWriterCellText({text,runs,style:{fontSize:12},widthPt:65});
    const fitted=layoutWriterCellText({text,runs,style:{fontSize:12},widthPt:65,heightPt:24});
    expect(natural.heightPt).toBeGreaterThan(24);
    expect(fitted.scale).toBeLessThan(1);
    expect(fitted.parts.map(p=>p.run.text).join('')).toBe(text.replace(/\n/g,''));
    for(const p of fitted.parts){
      expect(p.xPt+p.widthPt).toBeLessThanOrEqual(65.0001);
      expect(p.yPt+p.sizePt).toBeLessThanOrEqual(24.0001);
    }
  });
  it('preserves runs through ordinary text editing and kernel merge/split',()=>{
    const e=fixture();
    let next=updateWriterTableCellText([e],'table',0,0,'Area 23').elements;
    expect(next[0].tableData!.rows[0].cells[0].runs?.map(r=>r.text).join('')).toBe('Area 23');
    next=mergeWriterTableCells(next,createRectangularTableSelection({elementId:'table',startRowIndex:0,startColumnIndex:0,endRowIndex:0,endColumnIndex:1})).elements;
    let c=next[0].tableData!.rows[0].cells[0];
    expect(c.runs?.map(r=>r.text).join('')).toBe(c.text);
    expect(c.runs?.some(r=>r.script==='super')).toBe(true);
    expect(c.runs?.some(r=>r.italic)).toBe(true);
    next=splitWriterTableCell(next,'table',0,0).elements;
    c=next[0].tableData!.rows[0].cells[0];
    expect(c.runs?.map(r=>r.text).join('')).toBe(c.text);
    expect(next[0].tableData!.rows[0].cells[1].runs).toBeUndefined();
  });
  it('preserves rich content in the independent kernel and editable project ZIP',async()=>{
    const e=fixture();
    expect(getWriterTableProModel(e).cells.a1.runs?.some(r=>r.script==='super')).toBe(true);
    const pdf=await PDFDocument.create();pdf.addPage([400,600]);
    const saved=await exportPdfHubWriterProject({originalPdfBytes:await pdf.save(),documentFingerprint:'doc',elements:[e]});
    const opened=await importPdfHubWriterProject(saved.bytes);
    expect(opened.elements[0].tableData).toEqual(e.tableData);
  });
  it('exports actual DOCX run properties and superscript',async()=>{
    const portable=tableDataToPortableBlock(fixture()).block!;
    const doc=new Document({sections:[{children:[renderTableBlock(portable)]}]});
    const blob=await Packer.toBlob(doc);
    const zip=await JSZip.loadAsync(await blob.arrayBuffer());
    const xml=await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('Area ');
    expect(xml).toMatch(/<w:vertAlign[^>]*w:val="superscript"/);
    expect(xml).toMatch(/<w:b[\s/>]/);
    expect(xml).toMatch(/<w:i[\s/>]/);
  });
  it('exports a fixed-height rich table without adding pages',async()=>{
    const e=fixture();
    const c=e.tableData!.rows[0].cells[0];
    c.text='Area 2 '+ 'LONGTEXT '.repeat(20);
    c.runs=[{text:'Area ',bold:true},{text:'2',script:'super'},{text:c.text.slice(6),italic:true}];
    const pdf=await PDFDocument.create();pdf.addPage([400,600]);
    const result=await exportFlattenedWriterPdf({pdfBytes:await pdf.save(),elements:[e]});
    expect(result.flattenedElementCount).toBe(1);
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
    expect(c.runs.map(r=>r.text).join('')).toBe(c.text);
  });
  it('reopens an actual editable PDF with the original rich cell runs',async()=>{
    const e=fixture();
    const pdf=await PDFDocument.create();pdf.addPage([400,600]);
    const original=await pdf.save();
    const result=await exportRoundTripWriterPdf({pdfBytes:original,documentFingerprint:'doc',elements:[e]});
    const reopened=await extractWriterProjectFromPdf(result.bytes);
    expect(reopened).not.toBeNull();
    expect(reopened!.elements[0].tableData).toEqual(e.tableData);
    expect(reopened!.originalPdfBytes).toEqual(original);
  });
});
