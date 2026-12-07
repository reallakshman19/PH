// @vitest-environment node
import {describe,it,expect} from 'vitest';
import {PDFDocument} from 'pdf-lib';
import {createImageBoxElement,createRichTextBoxElement} from '@/core/writer-v2/writerElementFactory';
import {exportRoundTripWriterPdf} from '@/core/writer-v2/export/roundTripPdfExport';
import {prepareWorkflowDonor} from './editableDonor';
import {readDetachedEmbeddedWriterProject} from '@/core/writer-v2/export/projectImportController';
import {runGenerationRecipeOnSnapshot} from '../generateDocument/runIsolatedGeneration';
describe('editable donor pages',()=>{
  it('retains independently owned image assets when the same donor is inserted twice and extracted',async()=>{
    const pdf=await PDFDocument.create();pdf.addPage([400,600]);const bytes=await pdf.save();
    const now=new Date().toISOString();
    const asset={id:'image',documentFingerprint:'donor',kind:'image' as const,mimeType:'image/png',dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=',createdAt:now,updatedAt:now};
    const element=createImageBoxElement({documentFingerprint:'donor',pageIndex:0,rect:{x:20,y:30,width:100,height:100},imageAssetId:asset.id});
    const host=await exportRoundTripWriterPdf({pdfBytes:bytes,elements:[element],assets:[asset],documentFingerprint:'donor'});
    const result=await runGenerationRecipeOnSnapshot({id:'images',name:'Images',steps:[
      {op:'merge_files',donorFileIds:['a','b']},
      {op:'extract_pages',selector:{mode:'list',pages:[2]},outputName:'image.pdf'},
    ]},{workingBytes:bytes,pageCount:1,selectedPages:[],fileName:'target.pdf',now:new Date()},undefined,{a:host.bytes,b:host.bytes});
    expect(result.success,result.logs.join(' ')).toBe(true);
    const primary=await readDetachedEmbeddedWriterProject(result.finalBytes);
    expect(primary?.elements).toHaveLength(2);expect(primary?.assets).toHaveLength(2);
    expect(new Set(primary?.elements.map(e=>e.imageAssetId)).size).toBe(2);
    const extracted=await readDetachedEmbeddedWriterProject(result.outputFiles[0].bytes);
    expect(extracted?.elements).toHaveLength(1);expect(extracted?.assets).toHaveLength(1);
    expect(extracted?.elements[0].imageAssetId).toBe(extracted?.assets[0].id);
  });
  it('stages standalone image assets for a live Writer destination',async()=>{
    const pdf=await PDFDocument.create();pdf.addPage([400,600]);const bytes=await pdf.save();
    const now=new Date().toISOString();
    const asset={id:'live-donor-image',documentFingerprint:'donor',kind:'image' as const,mimeType:'image/png',dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=',createdAt:now,updatedAt:now};
    const element=createImageBoxElement({documentFingerprint:'donor',pageIndex:0,rect:{x:20,y:30,width:100,height:100},imageAssetId:asset.id});
    const host=await exportRoundTripWriterPdf({pdfBytes:bytes,elements:[element],assets:[asset],documentFingerprint:'donor'});
    const prepared=await prepareWorkflowDonor(host.bytes,'1',{workingBytes:bytes,pageCount:1,selectedPages:[],fileName:'target.pdf',options:{__writerFingerprint:'target',__terminalWriterTable:true}});
    expect(prepared.warnings).toEqual([]);expect(prepared.assets).toHaveLength(1);expect(prepared.elements).toHaveLength(1);
    expect(prepared.assets![0].documentFingerprint).toBe('target');expect(prepared.assets![0].id).not.toBe(asset.id);expect(prepared.elements[0].imageAssetId).toBe(prepared.assets![0].id);
    expect(prepared.assets![0].dataUrl).toBe(asset.dataUrl);
  });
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
