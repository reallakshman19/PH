// @vitest-environment node
import {describe,it,expect} from 'vitest';
import {PDFDocument} from 'pdf-lib';
import {createRichTextBoxElement} from '@/core/writer-v2/writerElementFactory';
import {exportRoundTripWriterPdf} from '@/core/writer-v2/export/roundTripPdfExport';
import {prepareWorkflowDonor} from './editableDonor';
describe('editable donor pages',()=>{
  it('selects original pages and remaps a donor editable textbox without flattening twice',async()=>{
    const pdf=await PDFDocument.create();pdf.addPage([400,600]);pdf.addPage([400,600]);
    const original=await pdf.save();
    const element=createRichTextBoxElement({documentFingerprint:'donor',pageIndex:1,rect:{x:20,y:30,width:140,height:60},text:'Donor valve'});
    const host=await exportRoundTripWriterPdf({pdfBytes:original,elements:[element],documentFingerprint:'donor'});
    const prepared=await prepareWorkflowDonor(host.bytes,'2',{workingBytes:original,pageCount:2,selectedPages:[],fileName:'target.pdf',options:{__writerFingerprint:'target',__terminalWriterTable:true}});
    expect(prepared.elements).toHaveLength(1);
    expect(prepared.elements[0]).toMatchObject({pageIndex:0,documentFingerprint:'target',plainText:'Donor valve'});
    expect(prepared.elements[0].id).not.toBe(element.id);
    expect((await PDFDocument.load(prepared.bytes)).getPageCount()).toBe(1);
  });
});
