// @vitest-environment node
import * as lib from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterEach, describe, expect, it } from 'vitest';
import { useAcroFormStore } from '@/core/pdf-forms/store';
import { useSessionStore } from '@/core/session/store';
import { useAnnotationStore } from '@/core/annotations/store';
import { capturePublicationState, isPublicationStateCurrent } from './publicationState';
import { composeEditablePdf, composeCommittedPdf } from './commitPipeline';
import { resolveDefaultPrintablePdfBytes } from './printPdfWorkflow';
import { readNativePdfAnnotations } from '@/core/pdf-annotations/nativeAnnotationReader';
import type { PdfAnnotation } from '@/core/annotations/types';

async function fixture(rotation:number) {
  const doc=await lib.PDFDocument.create();
  const first=doc.addPage([612,792]),control=doc.addPage([500,400]);
  control.setRotation(lib.degrees(rotation));
  first.drawText('SOURCE ROW',{x:72,y:700,size:12});
  control.drawText('UNCHANGED CONTROL',{x:40,y:300,size:12});
  const form=doc.getForm(),tag=form.createTextField('tag'),approved=form.createCheckBox('approved');
  tag.setText('SOURCE-TAG');tag.addToPage(first,{x:72,y:400,width:140,height:24});
  approved.addToPage(first,{x:72,y:350,width:18,height:18});
  return doc.save({useObjectStreams:false});
}
function controlBytes(doc:lib.PDFDocument) {
  const page=doc.getPage(1),contents=page.node.lookup(lib.PDFName.of('Contents'));
  const refs=contents instanceof lib.PDFArray?contents.asArray():[page.node.get(lib.PDFName.of('Contents'))!];
  return refs.map(ref=>{
    const stream=doc.context.lookup(ref);
    if(!(stream instanceof lib.PDFRawStream))throw Error('Expected decoded control stream');
    return Array.from(lib.decodePDFRawStream(stream).decode());
  });
}
function comment(cycle:number):PdfAnnotation {
  return {id:'cycle-'+cycle,type:'comment',pageNumber:1,
    rect:{x:240,y:150,width:36,height:30},data:{text:'NOTE-'+cycle},
    createdAt:cycle+1,updatedAt:cycle+1};
}
const form=()=>useAcroFormStore.getState();
afterEach(()=>{
  form().clearForm();
  useSessionStore.getState().clearDocument();
  useAnnotationStore.setState({annotations:[],nativeDeletionTombstones:[],hydratedDocumentKey:null,nativeIntegrity:{documentKey:null,status:'LOADING'}});
});
describe('publication keeps source deltas after verified-save bookkeeping',()=>{
  // 2 publication policies x 3 control rotations x 2 disk receipt histories,
  // 3 successive publication cycles each, against actual immutable source bytes.
  for(const flatten of [false,true])for(const rotation of [0,90,270])for(const receipt of [false,true]){
    it(`mixed publication: flattened=${flatten}, control rotation=${rotation}, disk receipt=${receipt}`,async()=>{
      const source=await fixture(rotation),key='mixed-'+rotation;
      useSessionStore.setState({workingBytes:source,documentKey:key,pageCount:2,fileName:'mixed.pdf'});
      await form().hydrateFromBytes(key,source);
      const sourceDoc=await lib.PDFDocument.load(source);
      const untouched=controlBytes(sourceDoc);
      form().setFieldValue('tag','SAVED-TAG');
      if(receipt)form().markSaved();
      expect(form().dirtyFieldNames).toEqual(receipt?[]:['tag']);
      for(let cycle=0;cycle<3;cycle++){
        form().setFieldValue('approved',cycle%2===0);
        const snapshot=capturePublicationState();
        expect(snapshot.formFieldValues?.tag).toBe('SAVED-TAG');
        expect(isPublicationStateCurrent(snapshot)).toBe(true);
        const bookmarks=[{id:'control',title:'Control sheet',pageNumber:2,createdAt:1}];
        const notes=Array.from({length:cycle+1},(_,i)=>comment(i));
        const compose=flatten?composeCommittedPdf:composeEditablePdf;
        const result=await compose({baseBytes:source,annotations:notes,writerElements:[],
          formFieldValues:snapshot.formFieldValues,customBookmarks:bookmarks});
        const reopened=await lib.PDFDocument.load(result.bytes);
        expect(result.pageCount).toBe(2);
        expect(controlBytes(reopened)).toEqual(untouched);
        expect(reopened.getPage(1).getRotation().angle).toBe(rotation);
        const root=reopened.catalog.lookup(lib.PDFName.of('Outlines'),lib.PDFDict);
        const first=root.lookup(lib.PDFName.of('First'),lib.PDFDict);
        expect(first.lookup(lib.PDFName.of('Dest'),lib.PDFArray).get(0).toString()).toBe(reopened.getPage(1).ref.toString());
        expect(root.lookup(lib.PDFName.of('Count'),lib.PDFNumber).asNumber()).toBe(1);
        const native=await readNativePdfAnnotations(result.bytes);
        expect(native.annotations.filter(a=>a.type==='comment')).toHaveLength(flatten?0:cycle+1);
        if(flatten){
          expect(reopened.getForm().getFields()).toHaveLength(0);
          const read=await getDocument({data:result.bytes.slice()}).promise;
          try {
            const text=(await (await read.getPage(1)).getTextContent({disableNormalization:true})).items.map(i=>'str' in i?i.str:'').join('');
            expect(text).toContain('SOURCE ROW');
            expect(text).toContain('SAVED-TAG');
          }finally{await read.destroy();}
        }else{
          expect(reopened.getForm().getTextField('tag').getText()).toBe('SAVED-TAG');
          expect(reopened.getForm().getCheckBox('approved').isChecked()).toBe(cycle%2===0);
        }
        if(receipt)form().markSaved();
        expect(useSessionStore.getState().workingBytes).toBe(source);
        expect(sourceDoc.getForm().getTextField('tag').getText()).toBe('SOURCE-TAG');
      }
    });
  }
  it('print does not bypass a previously saved form delta on the original working PDF',async()=>{
    const source=await fixture(0),key='print-delta';
    useSessionStore.setState({workingBytes:source,documentKey:key,pageCount:2,fileName:'print.pdf'});
    useAnnotationStore.setState({annotations:[],nativeDeletionTombstones:[],hydratedDocumentKey:key,nativeIntegrity:{documentKey:key,status:'COMPLETE'}});
    await form().hydrateFromBytes(key,source);
    form().setFieldValue('tag','PRINT-SAVED');
    form().markSaved();
    expect(form().dirtyFieldNames).toHaveLength(0);
    const result=await resolveDefaultPrintablePdfBytes();
    if(!result)throw Error('Expected PDF output');
    const read=await getDocument({data:result.bytes.slice()}).promise;
    try{
      const text=(await (await read.getPage(1)).getTextContent({disableNormalization:true})).items.map(i=>'str' in i?i.str:'').join('');
      expect(text).toContain('PRINT-SAVED');
    }finally{await read.destroy();}
  });
  it('reset respects last disk receipt; new source hydration discards old-source deltas',async()=>{
    await form().hydrateFromBytes('source-a',await fixture(0));
    form().setFieldValue('tag','RECEIPT');
    form().markSaved();
    form().setFieldValue('tag','UNSAVED');
    form().resetFormValues();
    expect(form().getPublicationFieldValues()).toEqual({tag:'RECEIPT'});
    await form().hydrateFromBytes('source-b',await fixture(90));
    expect(form().getPublicationFieldValues()).toEqual({});
  });
});
