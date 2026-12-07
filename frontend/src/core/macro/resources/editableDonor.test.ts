// @vitest-environment node
import {describe,it,expect} from 'vitest';
import {PDFDocument} from 'pdf-lib';
import {createImageBoxElement,createRichTextBoxElement} from '@/core/writer-v2/writerElementFactory';
import {exportRoundTripWriterPdf} from '@/core/writer-v2/export/roundTripPdfExport';
import {prepareWorkflowDonor} from './editableDonor';
import {rebindWorkflowElementAssets,workflowElementAssetIds} from './writerAssetReferences';
import {readDetachedEmbeddedWriterProject} from '@/core/writer-v2/export/projectImportController';
import {runGenerationRecipeOnSnapshot} from '../generateDocument/runIsolatedGeneration';
import {readPdfFlowPageBasis} from '@/core/writer-v2/export/pdfFlowPageBasis';
import {planExistingPdfWriterFlow} from '@/core/writer-v2/export/flattenedPdfExport';
import type {WriterElementV2} from '@/core/writer-v2/types';
describe('editable donor pages',()=>{
  it('rebinds only inline image nodes, retaining literal text and hyperlinks',()=>{
    const now=new Date().toISOString();const asset={id:'image-1',documentFingerprint:'donor',kind:'image' as const,mimeType:'image/png',dataUrl:'data:image/png;base64,AAAA',createdAt:now,updatedAt:now};
    const element=createRichTextBoxElement({documentFingerprint:'donor',pageIndex:0,rect:{x:20,y:30,width:140,height:60},text:'image-1'});
    const source={...element,editorStateJson:JSON.stringify({root:{children:[{type:'paragraph',children:[{type:'text',text:'image-1'},{type:'link',url:'image-1',children:[]}]},{type:'inline-image',src:'image-1',caption:'image-1'}]}})};
    expect(workflowElementAssetIds(source,[asset])).toEqual(['image-1']);
    const rebound=rebindWorkflowElementAssets(source,[asset],new Map([['image-1','new-id']]));
    expect(rebound.assetIds).toEqual(['new-id']);const nodes=JSON.parse(rebound.editorStateJson!).root.children;
    expect(nodes[0].children[0].text).toBe('image-1');expect(nodes[0].children[1].url).toBe('image-1');expect(nodes[1]).toMatchObject({src:asset.dataUrl,caption:'image-1'});
  });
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
  it('imports the measured continuation of an editable donor table without copying unrelated rows',async()=>{
    const pdf=await PDFDocument.create(),first=pdf.addPage([400,600]),second=pdf.addPage([400,600]);
    const table:WriterElementV2={
      id:'source-table',type:'tableBox',documentFingerprint:'donor',pageIndex:0,pageId:'first',
      rect:{x:20,y:30,width:260,height:80},style:{zIndex:1,fontSize:12,fontFamily:'Helvetica',padding:0},
      createdAt:'',updatedAt:'',hidden:false,locked:false,
      pdfFlowBasis:await readPdfFlowPageBasis(first),
      pdfFlowSlots:[{pageId:'second',pageIndex:1,basis:await readPdfFlowPageBasis(second),rect:{x:20,y:30,width:260,height:500}}],
      tableData:{columns:[{id:'c',label:'Item',width:260}],rows:Array.from({length:10},(_,i)=>({id:'row-'+i,cells:[{id:'cell-'+i,text:'Source item '+i}]}))},
    };
    const plan=await planExistingPdfWriterFlow(pdf,[table]);
    const frame=plan?.fragments.find(f=>f.pageIndex===1)?.table;
    expect(frame).toBeDefined();
    expect(frame!.start).toBeGreaterThan(0);
    expect(plan?.continuationPageCount).toBe(0);
    const bytes=await pdf.save();
    const host=await exportRoundTripWriterPdf({pdfBytes:bytes,elements:[table],documentFingerprint:'donor'});
    const prepared=await prepareWorkflowDonor(host.bytes,'2',{workingBytes:bytes,pageCount:2,selectedPages:[],fileName:'target.pdf',options:{__writerFingerprint:'target',__terminalWriterTable:true}});
    expect(prepared.elements).toHaveLength(1);
    const result=prepared.elements[0];
    expect(result.pageIndex).toBe(0);
    expect(result.tableData?.rows).toEqual(table.tableData!.rows.slice(frame!.start,frame!.end));
    expect(result.pdfFlowSlots).toEqual([]);
    expect(result.id).not.toBe(table.id);
    expect((await PDFDocument.load(prepared.bytes)).getPageCount()).toBe(1);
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
