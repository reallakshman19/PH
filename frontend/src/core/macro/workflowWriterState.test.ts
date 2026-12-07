// @vitest-environment node
import {describe,it,expect} from 'vitest';
import {PDFDocument} from 'pdf-lib';
import {createTableBoxElement} from '@/core/writer-v2/writerElementFactory';
import {remapWorkflowWriterState,materializeWorkflowWriterPdf} from './workflowWriterState';
import {executeMacroRecipe} from './executor';
import {readDetachedEmbeddedWriterProject} from '@/core/writer-v2/export/projectImportController';
import {runGenerationRecipeOnSnapshot} from './generateDocument/runIsolatedGeneration';
import type {MacroRecipe} from './types';
describe('workflow Writer ownership',()=>{
  it('retains editable tables across additive native content and nested operations',async()=>{
    const doc=await PDFDocument.create();doc.addPage([400,600]);
    const result=await runGenerationRecipeOnSnapshot({id:'mixed',name:'Mixed',steps:[
      {op:'place_table',representation:'editable',selector:{mode:'all'},x:36,y:36,width:220,tableData:{style:{fontSize:10},columns:[{id:'c1'}],rows:[{id:'r1',cells:[{id:'a',text:'Valve'}]}]}},
      {op:'conditional',condition:{type:'page_count_gt',value:0},then:[{op:'draw_text_on_pages',selector:{mode:'all'},text:'Native note',x:36,y:300,fontSize:12}]},
    ]},{workingBytes:await doc.save(),pageCount:1,selectedPages:[],fileName:'mixed.pdf',now:new Date()});
    expect(result.success,result.logs.join(' ')).toBe(true);
    const project=await readDetachedEmbeddedWriterProject(result.finalBytes);
    expect(project?.elements).toHaveLength(1);expect(result.outputFiles).toHaveLength(0);
  });
  it('retains an editable checkpoint when configured visible recovery is needed for rotation',async()=>{
    const doc=await PDFDocument.create();doc.addPage([400,600]);
    const result=await runGenerationRecipeOnSnapshot({id:'rotate',name:'Rotate',editableFallback:'visible',steps:[
      {op:'place_table',representation:'editable',selector:{mode:'all'},x:36,y:36,width:220,tableData:{style:{fontSize:10},columns:[{id:'c1'}],rows:[{id:'r1',cells:[{id:'a',text:'Valve'}]}]}},
      {op:'rotate_pages',selector:{mode:'all'},degrees:90},
    ]},{workingBytes:await doc.save(),pageCount:1,selectedPages:[],fileName:'rotate.pdf',now:new Date()});
    expect(result.success,result.logs.join(' ')).toBe(true);
    expect(result.outcome).toBe('completed_with_warnings');expect(result.outputFiles).toHaveLength(1);
    expect((await readDetachedEmbeddedWriterProject(result.outputFiles[0].bytes))?.elements).toHaveLength(1);
    expect((await PDFDocument.load(result.finalBytes)).getPage(0).getRotation().angle).toBe(90);
  });
  it('publishes detached editable tables in primary, extracted and split PDFs',async()=>{
    const doc=await PDFDocument.create();doc.addPage([400,600]);doc.addPage([400,600]);
    const original=await doc.save();
    const recipe:MacroRecipe={id:'detached',name:'Detached tables',steps:[
      {op:'place_table',representation:'editable',selector:{mode:'all'},x:36,y:36,width:220,tableData:{style:{fontSize:10},columns:[{id:'c1'}],rows:[{id:'r1',cells:[{id:'a',text:'Valve'}]}]}},
      {op:'extract_pages',selector:{mode:'list',pages:[2]},outputName:'extracted.pdf'},
      {op:'split_pages',selector:{mode:'list',pages:[1]},outputName:'split.pdf'},
    ]};
    const result=await runGenerationRecipeOnSnapshot(recipe,{workingBytes:original,pageCount:2,selectedPages:[],fileName:'input.pdf',now:new Date()});
    expect(result.success,result.logs.join(' ')).toBe(true);
    expect(result.outputFiles.map(f=>f.name)).toEqual(['extracted.pdf','split.pdf']);
    for(const bytes of [result.finalBytes,...result.outputFiles.map(f=>f.bytes)]){
      expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
      const project=await readDetachedEmbeddedWriterProject(bytes);
      expect(project?.elements).toHaveLength(1);
      expect(project?.elements[0].pageIndex).toBe(0);
    }
    expect((await PDFDocument.load(original)).getPageCount()).toBe(2);
  });
  it('copies the exact occurrence rather than the original page',()=>{
    const first=createTableBoxElement({documentFingerprint:'doc',pageIndex:0,rect:{x:10,y:10,width:100,height:80}});
    const second={...first,id:'on-copy',pageIndex:1};
    const before=[{sourceIndex:0,instanceId:'source-0'},{sourceIndex:0,instanceId:'new-1',copiedFromInstanceId:'source-0'}];
    const result=remapWorkflowWriterState({elements:[first,second]},before,[before[0],before[1],{sourceIndex:0,instanceId:'new-2',copiedFromInstanceId:'new-1'}]);
    expect(result.elements.map(e=>e.pageIndex)).toEqual([0,1,2]);expect(result.elements[2].id).not.toBe(second.id);
    expect(result.elements[2].tableData).toEqual(second.tableData);
  });
  it('preserves an editable table through duplication and reordering of actual PDF pages',async()=>{
    const doc=await PDFDocument.create();doc.addPage([400,600]);doc.addPage([400,600]);
    const recipe:MacroRecipe={id:'carry',name:'Carry table',steps:[
      {op:'place_table',representation:'editable',selector:{mode:'list',pages:[1]},x:36,y:36,width:220,tableData:{style:{fontSize:10},columns:[{id:'c1'}],rows:[{id:'r1',cells:[{id:'a',text:'Valve'}]}]}},
      {op:'duplicate_pages',selector:{mode:'list',pages:[1]}},
      {op:'reorder_pages',order:[3,2,1]},
    ]};
    const result=await executeMacroRecipe(recipe,{workingBytes:await doc.save(),pageCount:2,selectedPages:[],fileName:'input.pdf',options:{__writerFingerprint:'doc'}});
    expect(result.success,result.logs.join(' ')).toBe(true);
    expect(result.stagedWriterState?.elements.map(e=>e.pageIndex)).toEqual([1,2]);
    expect(new Set(result.stagedWriterState?.elements.map(e=>e.id)).size).toBe(2);
    const output=await materializeWorkflowWriterPdf(result.finalBytes,result.stagedWriterState);
    expect((await PDFDocument.load(output.bytes)).getPageCount()).toBe(3);
  });
});
