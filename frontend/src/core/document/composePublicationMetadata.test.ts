// @vitest-environment node
import * as lib from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { composePublicationMetadata } from './composePublicationMetadata';
import { applyAcroFormUpdatesToPdf } from '@/core/pdf-forms/acroFormEngine';
import { writeCustomBookmarksToPdfOutlines } from '@/core/pdf/pdfOutlines';

function controlStream(doc: lib.PDFDocument) {
  const page = doc.getPage(1);
  const contents = page.node.lookup(lib.PDFName.of('Contents'));
  const entries = contents instanceof lib.PDFArray ? contents.asArray() : [page.node.get(lib.PDFName.of('Contents'))!];
  return entries.map(ref => {
    const stream = doc.context.lookup(ref);
    if (!(stream instanceof lib.PDFRawStream)) throw Error('Missing decoded control stream');
    return Array.from(lib.decodePDFRawStream(stream).decode());
  });
}
async function fixture() {
  const doc = await lib.PDFDocument.create();
  const page = doc.addPage([400,500]), control = doc.addPage([612,792]);
  control.drawText('UNCHANGED CONTROL',{x:40,y:700,size:12});
  const form = doc.getForm();
  form.createTextField('tag').addToPage(page,{x:40,y:300,width:160,height:25});
  form.createCheckBox('approved').addToPage(page,{x:40,y:260,width:20,height:20});
  return doc.save({useObjectStreams:false});
}
const bookmarks = [{id:'sheet-2',title:'Control sheet',pageNumber:2,createdAt:1}];
function outlineTargets(doc:lib.PDFDocument) {
  const root=doc.catalog.lookup(lib.PDFName.of('Outlines'),lib.PDFDict);
  const first=root.lookup(lib.PDFName.of('First'),lib.PDFDict);
  const dest=first.lookup(lib.PDFName.of('Dest'),lib.PDFArray);
  return {title:first.lookup(lib.PDFName.of('Title'),lib.PDFHexString).decodeText(),
    page:dest.get(0).toString(),count:root.lookup(lib.PDFName.of('Count'),lib.PDFNumber).asNumber()};
}
describe('shared publication form and outline context',()=>{
  for(const flatten of [false,true])it('matches the prior separate writers and keeps control content ('+flatten+')',async()=>{
    const bytes=await fixture();
    const original=await lib.PDFDocument.load(bytes);
    const values={tag:'TAG-123',approved:true};
    const old=await writeCustomBookmarksToPdfOutlines(await applyAcroFormUpdatesToPdf(bytes,values,{flatten}),bookmarks);
    const next=await composePublicationMetadata(bytes,{formFieldValues:values,flattenFormFields:flatten,customBookmarks:bookmarks});
    if(!next)throw Error('Expected metadata publication');
    const current=await lib.PDFDocument.load(next.bytes), prior=await lib.PDFDocument.load(old);
    expect(next.pageCount).toBe(2);
    expect(controlStream(current)).toEqual(controlStream(original));
    expect(current.getPages().map(p=>p.getSize())).toEqual(prior.getPages().map(p=>p.getSize()));
    expect(outlineTargets(current)).toEqual({title:'Control sheet',page:current.getPage(1).ref.toString(),count:1});
    expect(outlineTargets(prior).title).toBe(outlineTargets(current).title);
    if(flatten){
      expect(current.getForm().getFields()).toHaveLength(0);
      expect(prior.getForm().getFields()).toHaveLength(0);
      for(const output of [old,next.bytes]){
        const pdf=await getDocument({data:output.slice()}).promise;
        try {
          const text=(await (await pdf.getPage(1)).getTextContent({disableNormalization:true})).items
            .map(item=>'str' in item?item.str:'').join('');
          expect(text).toContain('TAG-123');
        }finally{await pdf.destroy();}
      }
    }else{
      expect(current.getForm().getTextField('tag').getText()).toBe('TAG-123');
      expect(current.getForm().getCheckBox('approved').isChecked()).toBe(true);
      expect(current.getForm().getTextField('tag').getText()).toBe(prior.getForm().getTextField('tag').getText());
    }
    let cycle=next.bytes;
    for(let i=0;i<3;i++){
      const result=await composePublicationMetadata(cycle,{flattenFormFields:false,customBookmarks:bookmarks});
      expect(result?.bytes).toBe(cycle);
      expect(result?.pageCount).toBe(2);
      cycle=result!.bytes;
    }
  });
  it('preserves the form serializer default-page insertion before outline resolution',async()=>{
    const doc=await lib.PDFDocument.create();
    doc.getForm().createTextField('tag');
    const bytes=await doc.save({addDefaultPage:false,useObjectStreams:false});
    const bookmarks=[{id:'new-page',title:'First sheet',pageNumber:1,createdAt:1}];
    const values={tag:'TAG'};
    const old=await writeCustomBookmarksToPdfOutlines(await applyAcroFormUpdatesToPdf(bytes,values),bookmarks);
    const result=await composePublicationMetadata(bytes,{formFieldValues:values,flattenFormFields:false,customBookmarks:bookmarks});
    const actual=await lib.PDFDocument.load(result!.bytes), expected=await lib.PDFDocument.load(old);
    expect(result?.pageCount).toBe(expected.getPageCount());
    expect(outlineTargets(actual)).toEqual({title:'First sheet',page:actual.getPage(0).ref.toString(),count:1});
  });
  it('returns no work for a metadata-free publication',async()=>{
    expect(await composePublicationMetadata(await fixture(),{flattenFormFields:false})).toBeUndefined();
  });
});
