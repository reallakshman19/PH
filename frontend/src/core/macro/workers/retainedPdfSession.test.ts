// @vitest-environment node
import {describe,it,expect,vi} from 'vitest';
import {PDFDocument} from 'pdf-lib';
import {PdfLibMutationEngine} from '@/adapters/pdf-mutation/PdfLibMutationEngine';
import {RetainedWorkflowPdfSession} from './retainedPdfSession';
import {exactPrefix} from './calloutWriteProtocol';

describe('retained native PDF session',()=>{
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
