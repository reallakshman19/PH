// @vitest-environment node
import {describe,it,expect,vi} from 'vitest';
import {PDFDocument,PDFName,PDFDict,PDFString,PDFArray,PDFRawStream,decodePDFRawStream} from 'pdf-lib';
import {executeMacroRecipe} from '../executor';
import type {MacroRecipe} from '../types';
import {PdfLibMutationEngine} from '@/adapters/pdf-mutation/PdfLibMutationEngine';
import {RetainedWorkflowPdfSession} from './retainedPdfSession';
import {exactPrefix} from './calloutWriteProtocol';
import {capturePageLabels} from '@/adapters/pdf-mutation/nativePageDependencies';
import {pdfLib} from '@/core/pdf/lazyPdfLib';

describe('retained native PDF session',()=>{

  it.each(['incremental', 'full'] as const)('reopens every appended same-page edit after successive %s checkpoints', async (mode) => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 400]).drawText('ORIGINAL BASE', { x: 30, y: 35 });
    const source = await doc.save();
    const session = new RetainedWorkflowPdfSession();
    const textOnPage = async (bytes: Uint8Array) => {
      const reopened = await PDFDocument.load(bytes);
      const content = reopened.getPage(0).node.lookup(PDFName.of('Contents'), PDFArray);
      const streams = Array.from({ length: content.size() }, (_, index) => content.lookup(index, PDFRawStream));
      return streams.map((stream) => new TextDecoder().decode(decodePDFRawStream(stream).decode())).join('\n');
    };
    const encoded = (text: string) => Buffer.from(text, 'ascii').toString('hex').toUpperCase();
    try {
      const notes = ['FIRST RETAINED', 'SECOND RETAINED', 'THIRD RETAINED'];
      let bytes = source;
      for (const [index, text] of notes.entries()) {
        const next = await session.execute(bytes, {
          kind: 'text', checkpointMode: mode,
          options: { pages: [0], text, x: 30, y: 75 + index * 20, fontSize: 12, color: '#000000', opacity: 1, align: 'left',
            fileName: 'source.pdf', now: new Date(0), enablePageNumberToken: false, enableFileNameToken: false, enableDateToken: false },
        });
        if (mode === 'incremental') expect(exactPrefix(bytes, next.bytes)).toBe(true);
        const output = await textOnPage(next.bytes);
        for (const note of ['ORIGINAL BASE', ...notes.slice(0, index + 1)]) {
          expect(output.split(encoded(note)).length - 1).toBe(1);
        }
        for (const nextNote of notes.slice(index + 1)) expect(output).not.toContain(encoded(nextNote));
        bytes = next.bytes;
      }
    } finally {
      session.dispose();
    }
  });

  it('does not report an intentional full structural checkpoint as incremental fallback',async()=>{
    const doc=await PDFDocument.create();doc.addPage([300,400]);doc.addPage([500,600]);const source=await doc.save();
    const recipe:MacroRecipe={id:'structural',name:'Structural group',pdfMutationMode:'main',pdfCheckpointMode:'incremental',steps:[{op:'select_pages',selector:{mode:'list',pages:[1]}},{op:'duplicate_pages',selector:{mode:'selected'}}]};
    const result=await executeMacroRecipe(recipe,{workingBytes:source,pageCount:2,selectedPages:[],currentPage:1,fileName:'source.pdf'});
    expect(result.success).toBe(true);
    expect(result.outcome).toBe('completed');
    expect(result.logs.join(' ')).not.toContain('Incremental checkpoint unavailable');
    expect((await PDFDocument.load(result.finalBytes)).getPageCount()).toBe(3);
  });
  it('reuses accepted checkpoint signatures without overlooking later native mutations',async()=>{
    const doc=await PDFDocument.create();doc.addPage([300,400]);doc.addPage([500,600]);const source=await doc.save();
    const session=new RetainedWorkflowPdfSession();
    try{
      const first=await session.execute(source,{kind:'rotate',pages:[0],degrees:90,checkpointMode:'incremental'});
      const second=await session.execute(first.bytes,{kind:'rotate',pages:[1],degrees:180,checkpointMode:'incremental'});
      const third=await session.execute(second.bytes,{kind:'rotate',pages:[0],degrees:270,checkpointMode:'incremental'});
      expect(first.incremental).toBe(true);expect(second.incremental).toBe(true);expect(third.incremental).toBe(true);
      expect(exactPrefix(first.bytes,second.bytes)).toBe(true);expect(exactPrefix(second.bytes,third.bytes)).toBe(true);
      const reopened=await PDFDocument.load(third.bytes);
      expect(reopened.getPages().map(page=>page.getRotation().angle)).toEqual([0,180]);
      // An abandoned branch must not reuse the checkpoint of a different PDF.
      const other=await session.execute(first.bytes,{kind:'rotate',pages:[0],degrees:90,checkpointMode:'incremental'});
      expect((await PDFDocument.load(other.bytes)).getPages().map(page=>page.getRotation().angle)).toEqual([180,0]);
    }finally{session.dispose();}
  });
  it('preserves local named destinations and label identity on replacement and reorder',async()=>{
    const doc=await PDFDocument.create();const first=doc.addPage([300,400]);const second=doc.addPage([500,600]);
    doc.catalog.set(PDFName.of('Dests'),doc.context.obj({Target:[second.ref,PDFName.of('Fit')]}));
    doc.catalog.set(PDFName.of('PageLabels'),doc.context.obj({Nums:[0,{S:'r'},1,{S:'D',St:10}]}));
    const source=await doc.save();const session=new RetainedWorkflowPdfSession();
    try{const replaced=await session.execute(source,{kind:'replace',at:1,donor:source,donorPage:0});
      const reordered=await session.execute(replaced.bytes,{kind:'reorder',order:[1,0]});const output=await PDFDocument.load(reordered.bytes);
      const target=output.catalog.lookup(PDFName.of('Dests'),PDFDict).lookup(PDFName.of('Target'),PDFArray);
      expect(target.get(0).toString()).toBe(output.getPage(0).ref.toString());
      const labels=capturePageLabels(output,await pdfLib());expect(labels?.get(output.getPage(0).ref.toString())).toMatchObject({style:'decimal',startNumber:10});
      expect(labels?.get(output.getPage(1).ref.toString())).toMatchObject({style:'roman-lower',startNumber:1});
      expect(first.ref.toString()).not.toBe(second.ref.toString());
    }finally{session.dispose();}
  });
  it('preserves original catalog and independent page annotation ownership during duplication and replacement',async()=>{
    const doc=await PDFDocument.create();const page=doc.addPage([300,400]);doc.addPage([500,600]);doc.setTitle('Catalog title');
    const annot=doc.context.obj({Type:'Annot',Subtype:'Text',Rect:[10,20,30,40],P:page.ref,NM:PDFString.of('original-note')});
    const ref=doc.context.register(annot);page.node.set(PDFName.of('Annots'),doc.context.obj([ref]));
    const source=await doc.save();const session=new RetainedWorkflowPdfSession();
    try{
      const duplicated=await session.execute(source,{kind:'duplicate',pages:[0]});
      const reopened=await PDFDocument.load(duplicated.bytes);expect(reopened.getTitle()).toBe('Catalog title');expect(reopened.getPageCount()).toBe(3);
      const original=reopened.getPage(0),copy=reopened.getPage(1);
      const originalAnnots=original.node.lookup(PDFName.of('Annots'),PDFArray);const copyAnnots=copy.node.lookup(PDFName.of('Annots'),PDFArray);
      expect(originalAnnots.get(0).toString()).not.toBe(copyAnnots.get(0).toString());
      expect(originalAnnots.lookup(0,PDFDict).get(PDFName.of('P'))?.toString()).toBe(original.ref.toString());
      expect(copyAnnots.lookup(0,PDFDict).get(PDFName.of('P'))?.toString()).toBe(copy.ref.toString());
      const replaced=await session.execute(duplicated.bytes,{kind:'replace',at:2,donor:source,donorPage:0});
      const output=await PDFDocument.load(replaced.bytes);expect(output.getTitle()).toBe('Catalog title');expect(output.getPageCount()).toBe(3);
      const replacement=output.getPage(2);expect(replacement.node.lookup(PDFName.of('Annots'),PDFArray).lookup(0,PDFDict).get(PDFName.of('P'))?.toString()).toBe(replacement.ref.toString());
    }finally{session.dispose();}
  });
  it('serializes compatible recipe edits once and replays a failed group without losing independent operations',async()=>{
    const doc=await PDFDocument.create();doc.addPage([300,400]);const source=await doc.save();
    const rotate={op:'rotate_pages' as const,selector:{mode:'all' as const},degrees:90 as const};
    const text={op:'draw_text_on_pages' as const,selector:{mode:'all' as const},text:'Native text',x:20,y:30,fontSize:12};
    const recipe:MacroRecipe={id:'defer',name:'Deferred native edits',pdfMutationMode:'main',pdfDeferredGroupSize:8,steps:[rotate,text,rotate]};
    const ctx={workingBytes:source,pageCount:1,selectedPages:[],fileName:'source.pdf'};
    const checkpoint=vi.spyOn((await import('@/adapters/pdf-mutation/PdfLibMutationEngine')).PdfLibMutationSession.prototype,'checkpoint');
    try{
      const result=await executeMacroRecipe(recipe,ctx);expect(result.success,result.logs.join(' ')).toBe(true);expect(result.stepResults).toHaveLength(3);expect(checkpoint).toHaveBeenCalledTimes(1);
      expect((await PDFDocument.load(result.finalBytes)).getPage(0).getRotation().angle).toBe(180);
      const replay=await executeMacroRecipe({...recipe,steps:[rotate,{...text,text:'Unsupported emoji 🚀'},rotate]},ctx);
      expect(replay.success,replay.logs.join(' ')).toBe(true);expect(replay.stepResults.map(step=>step.status)).toEqual(['success','error','success']);
      expect((await PDFDocument.load(replay.finalBytes)).getPage(0).getRotation().angle).toBe(180);
      expect(replay.logs.some(log=>log.includes('replaying individual operations'))).toBe(true);
    }finally{checkpoint.mockRestore();}
  });
  it('groups structural edits and retains actual page occurrence order',async()=>{
    const doc=await PDFDocument.create();doc.addPage([300,400]);doc.addPage([500,600]);const source=await doc.save();
    const recipe:MacroRecipe={id:'structural-group',name:'Structural group',pdfMutationMode:'main',pdfDeferredGroupSize:8,steps:[{op:'duplicate_pages',selector:{mode:'list',pages:[1]}},{op:'reorder_pages',order:[3,1,2]},{op:'remove_pages',selector:{mode:'list',pages:[2]}},{op:'rotate_pages',selector:{mode:'list',pages:[2]},degrees:90}]};
    const result=await executeMacroRecipe(recipe,{workingBytes:source,pageCount:2,selectedPages:[1],fileName:'source.pdf'});
    expect(result.success,result.logs.join(' ')).toBe(true);expect(result.stepResults).toHaveLength(4);expect(result.pageLineage?.map(page=>page.sourceIndex)).toEqual([1,0]);
    const output=await PDFDocument.load(result.finalBytes);expect(output.getPageCount()).toBe(2);expect(output.getPage(0).getWidth()).toBe(500);expect(output.getPage(1).getRotation().angle).toBe(90);
    expect(result.stepResults.filter(step=>step.sideEffects.some(effect=>effect.type==='bytes_updated'))).toHaveLength(1);
  });
  it('imports and removes interactive field ownership on retained native pages',async()=>{
    const donor=await PDFDocument.create();const first=donor.addPage([300,400]);const second=donor.addPage([300,400]);
    const field=donor.getForm().createTextField('group.tag');field.addToPage(first,{x:20,y:30,width:100,height:24});field.addToPage(second,{x:20,y:30,width:100,height:24});field.setText('TAG-001');
    const source=await donor.save();
    const base=await PDFDocument.create();base.addPage([300,400]);const baseBytes=await base.save();
    const session=new RetainedWorkflowPdfSession();
    try{
      const imported=await session.execute(baseBytes,{kind:'append',donors:[source]});
      const doc=await PDFDocument.load(imported.bytes);
      expect(doc.getForm().getTextField('group.tag').getText()).toBe('TAG-001');
      expect(doc.getForm().getTextField('group.tag').acroField.getWidgets()).toHaveLength(2);
      const extracted=await session.execute(imported.bytes,{kind:'extract',pages:[1]});
      const part=await PDFDocument.load(extracted.bytes);
      expect(part.getForm().getTextField('group.tag').acroField.getWidgets()).toHaveLength(1);
      const removed=await session.execute(imported.bytes,{kind:'remove',pages:[1]});
      const remainder=await PDFDocument.load(removed.bytes);
      expect(remainder.getForm().getTextField('group.tag').acroField.getWidgets()).toHaveLength(1);
    }finally{session.dispose();}
  });
  it('keeps selection changes inside a shared native checkpoint',async()=>{
    const doc=await PDFDocument.create();doc.addPage([300,400]);doc.addPage([500,600]);const source=await doc.save();
    const recipe:MacroRecipe={id:'select-group',name:'Selection group',pdfMutationMode:'main',pdfDeferredGroupSize:8,steps:[{op:'select_pages',selector:{mode:'list',pages:[2]}},{op:'rotate_pages',selector:{mode:'selected'},degrees:90},{op:'select_pages',selector:{mode:'list',pages:[1]}},{op:'rotate_pages',selector:{mode:'selected'},degrees:180}]};
    const checkpoint=vi.spyOn((await import('@/adapters/pdf-mutation/PdfLibMutationEngine')).PdfLibMutationSession.prototype,'checkpoint');
    try{
      const result=await executeMacroRecipe(recipe,{workingBytes:source,pageCount:2,selectedPages:[],fileName:'source.pdf'});
      expect(result.success,result.logs.join(' ')).toBe(true);
      expect(checkpoint).toHaveBeenCalledTimes(1);
      const output=await PDFDocument.load(result.finalBytes);
      expect(output.getPages().map(page=>page.getRotation().angle)).toEqual([180,90]);
      expect(result.selectedPages).toEqual([1]);
    }finally{checkpoint.mockRestore();}
  });
  it('uses the current operation cancellation token on a retained revision',async()=>{
    const doc=await PDFDocument.create();doc.addPage([300,400]);const source=await doc.save();
    const session=new RetainedWorkflowPdfSession();
    const firstSignal=new AbortController(),secondSignal=new AbortController();
    try{
      const first=await session.execute(source,{kind:'rotate',pages:[0],degrees:90},firstSignal.signal);
      firstSignal.abort();
      const second=await session.execute(first.bytes,{kind:'rotate',pages:[0],degrees:90},secondSignal.signal);
      expect((await PDFDocument.load(second.bytes)).getPage(0).getRotation().angle).toBe(180);
      secondSignal.abort();
      await expect(session.execute(second.bytes,{kind:'rotate',pages:[0],degrees:90},secondSignal.signal)).rejects.toThrow();
      const recovered=await session.execute(second.bytes,{kind:'extract',pages:[0]});
      expect((await PDFDocument.load(recovered.bytes)).getPage(0).getRotation().angle).toBe(180);
    }finally{session.dispose();}
  });
  it('keeps one parsed document across edits and detached extraction, then reopens the accepted source after failure',async()=>{
    const doc=await PDFDocument.create();doc.addPage([300,400]);doc.addPage([500,600]);doc.setTitle('Retained source');
    const source=await doc.save();
    const engineOpen=vi.spyOn(PdfLibMutationEngine.prototype,'open');
    const session=new RetainedWorkflowPdfSession();
    try{
      const rotated=await session.execute(source,{kind:'rotate',pages:[0],degrees:90,checkpointMode:'incremental'});
      expect(exactPrefix(source,rotated.bytes)).toBe(true);
      const extracted=await session.execute(rotated.bytes,{kind:'extract',pages:[0]});
      const extraction=await PDFDocument.load(extracted.bytes);
      expect(extraction.getPageCount()).toBe(1);expect(extraction.getPage(0).getRotation().angle).toBe(90);
      const inserted=await session.execute(rotated.bytes,{kind:'insert-blank',indices:[1,2,3],size:{width:200,height:250},checkpointMode:'incremental'});
      expect(inserted.pageCount).toBe(5);expect(exactPrefix(rotated.bytes,inserted.bytes)).toBe(true);
      const reordered=await session.execute(inserted.bytes,{kind:'reorder',order:[4,0,1,2,3]});
      expect(engineOpen).toHaveBeenCalledTimes(1);
      const result=await PDFDocument.load(reordered.bytes);
      expect(result.getTitle()).toBe('Retained source');expect(result.getPage(0).getWidth()).toBe(500);expect(result.getPage(1).getRotation().angle).toBe(90);
      await expect(session.execute(reordered.bytes,{kind:'rotate',pages:[0,99],degrees:90})).rejects.toThrow();
      const recovered=await session.execute(reordered.bytes,{kind:'remove',pages:[4]});
      expect(engineOpen).toHaveBeenCalledTimes(2);
      const reopened=await PDFDocument.load(recovered.bytes);
      expect(reopened.getPageCount()).toBe(4);expect(reopened.getPage(0).getRotation().angle).toBe(0);
      expect((await PDFDocument.load(source)).getPageCount()).toBe(2);
    }finally{session.dispose();engineOpen.mockRestore();}
  });
});
