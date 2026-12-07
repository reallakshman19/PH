import {describe,it,expect,vi} from 'vitest';
import {PdfEditAdapter} from '@/adapters/pdf-edit/PdfEditAdapter';
import {PDFDocument} from 'pdf-lib';
import {executeMacroRecipe} from './executor';
import {outputReference} from './resources/outputBindings';
import {replaceWorkflowResourceReferences} from './resources/persistBindings';
import type {MacroRecipe,MacroExecutionContext} from './types';
async function context():Promise<MacroExecutionContext>{
  const pdf=await PDFDocument.create();pdf.addPage([400,500]);pdf.addPage([600,700]);
  return {workingBytes:await pdf.save(),pageCount:2,selectedPages:[],currentPage:1,fileName:'source.pdf'};
}
describe('workflow dataflow and interruption recovery',()=>{
  it('reuses a real extracted PDF and skips a disabled structural step',async()=>{
    const recipe:MacroRecipe={id:'output',name:'Output',steps:[
      {op:'remove_pages',selector:{mode:'all'},enabled:false},
      {op:'extract_pages',selector:{mode:'list',pages:[2]},outputKey:'cover'},
      {op:'insert_pdf',donorFileId:outputReference('cover'),atIndex:0},
    ]};
    const result=await executeMacroRecipe(recipe,await context());
    expect(result.success).toBe(true);
    expect(result.stepResults[0].skipped).toBe(true);
    expect((await PDFDocument.load(result.finalBytes)).getPages().map(p=>p.getWidth())).toEqual([600,400,600]);
    expect(result.outputFiles).toHaveLength(1);
  });
  it('does not reuse an earlier named output when the next producer fails',async()=>{
    const ctx=await context();const result=await executeMacroRecipe({id:'alias-recovery',name:'Alias recovery',steps:[
      {op:'extract_pages',selector:{mode:'list',pages:[2]},outputKey:'cover'},
      {op:'extract_pages',selector:{mode:'list',pages:[99]},outputKey:'cover'},
      {op:'insert_pdf',donorFileId:outputReference('cover'),atIndex:0},
    ]},ctx);
    expect(result.outputFiles).toHaveLength(1);expect((await PDFDocument.load(result.finalBytes)).getPageCount()).toBe(2);
  });
  it('retains a completed top-level mutation as a separate recovery PDF on cancellation',async()=>{
    const ctx=await context();const controller=new AbortController();
    const result=await executeMacroRecipe({id:'cancel',name:'Cancel',steps:[
      {op:'rotate_pages',selector:{mode:'all'},degrees:90},
      {op:'rotate_pages',selector:{mode:'all'},degrees:180},
    ]},{...ctx,options:{abortSignal:controller.signal}},progress=>{if(progress.current===2)controller.abort();});
    expect(result.status).toBe('cancelled');
    expect(result.recoveryOutcome).toBe('recovered');
    expect(result.finalBytes).toEqual(ctx.workingBytes);
    expect((await PDFDocument.load(result.outputFiles[0].bytes)).getPage(0).getRotation().angle).toBe(90);
  });
  it('preserves completed branch mutations when the next nested operation is cancelled',async()=>{
    const ctx=await context();const controller=new AbortController();
    const original=PdfEditAdapter.rotatePages.bind(PdfEditAdapter);
    let calls=0;
    const spy=vi.spyOn(PdfEditAdapter,'rotatePages').mockImplementation((...args)=>{if(++calls===2)controller.abort();return original(...args);});
    try{
      const result=await executeMacroRecipe({id:'nested-recover',name:'Nested',steps:[{op:'conditional',condition:{type:'page_count_gt',value:0},then:[{op:'rotate_pages',selector:{mode:'all'},degrees:90},{op:'rotate_pages',selector:{mode:'all'},degrees:180}]}]},{...ctx,options:{abortSignal:controller.signal}});
      expect(result.status).toBe('cancelled');expect(result.recoveryOutcome).toBe('recovered');
      expect((await PDFDocument.load(result.outputFiles[0].bytes)).getPage(0).getRotation().angle).toBe(90);
      expect(result.finalBytes).toEqual(ctx.workingBytes);
    }finally{spy.mockRestore();}
  });
  it('keeps a usable PDF when splitting all pages',async()=>{
    const ctx=await context();
    const result=await executeMacroRecipe({id:'all',name:'All',steps:[{op:'split_pages',selector:{mode:'all'}}]},ctx);
    expect(result.outcome).toBe('completed_with_warnings');
    expect(result.finalBytes).toEqual(ctx.workingBytes);
    expect((await PDFDocument.load(result.outputFiles[0].bytes)).getPageCount()).toBe(2);
  });
  it('uses run variables and later branch assignments in the same execution',async()=>{
    const result=await executeMacroRecipe({id:'vars',name:'Vars',runtimeVariables:{mode:'review'},steps:[{op:'conditional',condition:{type:'custom_var_equals',key:'mode',value:'review'},then:[{op:'apply_template_vars',vars:{output:'reviewed.pdf'}},{op:'extract_pages',selector:{mode:'all'},outputName:'{{output}}'}]}]},await context());
    expect(result.outputFiles.map(file=>file.name)).toEqual(['reviewed.pdf']);
  });
  it('rewrites donor range keys without changing ordinary text',()=>{
    const recipe:MacroRecipe={id:'persist',name:'Persist',steps:[
      {op:'merge_files',donorFileIds:['cover'],donorPageRanges:{cover:'2,1'}},
      {op:'apply_template_vars',vars:{note:'cover'}},
    ]};
    const next=replaceWorkflowResourceReferences(recipe,new Map([['cover','saved-cover']]));
    expect(next.steps[0]).toEqual({op:'merge_files',donorFileIds:['saved-cover'],donorPageRanges:{'saved-cover':'2,1'}});
    expect(next.steps[1]).toEqual(recipe.steps[1]);
  });
});
