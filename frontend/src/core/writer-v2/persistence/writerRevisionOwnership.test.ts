// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { PDFDocument, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { useSessionStore } from '@/core/session/store';
import { useWriterV2Store } from '../writerV2Store';
import { createRichTextBoxElement, createImageBoxElement } from '../writerElementFactory';
import { createPdfOverlayWriterDocumentMeta, createBlankWriterDocumentMeta } from '../writerDocumentMode';
import { exportFlattenedWriterPdf } from '../export/flattenedPdfExport';
import { ownsPdfOverlayRevision, rekeyPdfFlowWriterRevision } from './writerRevisionOwnership';
import { publishPdfFlowRevision, hasPublishedPdfFlowRevision } from './writerFlowRevision';

const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const writer=()=>useWriterV2Store.getState();
const session=()=>useSessionStore.getState();
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=';
async function fixture(withImage=false) {
  const doc=await PDFDocument.create();
  doc.addPage([612,792]).drawText('NATIVE SOURCE',{x:72,y:710});
  doc.addPage([500,400]).drawText('CONTROL PAGE',{x:40,y:300});
  const bytes=await doc.save(),key=hash(bytes),now=new Date().toISOString();
  session().openDocument({documentKey:key,bytes,fileName:'writer-revision.pdf',pageCount:2});
  const box=createRichTextBoxElement({documentFingerprint:key,pageIndex:0,rect:{x:50,y:120,width:200,height:65},text:'RETAINED WRITER'});
  const asset={id:'real-image',documentFingerprint:key,kind:'image' as const,mimeType:'image/png',dataUrl:png,createdAt:now,updatedAt:now};
  const image=createImageBoxElement({documentFingerprint:key,pageIndex:0,rect:{x:50,y:200,width:50,height:50},imageAssetId:asset.id});
  writer().hydrateWriterSession({documentFingerprint:key,elements:withImage?[box,image]:[box],
    assetRecords:withImage?[asset]:[],documentMeta:createPdfOverlayWriterDocumentMeta({documentFingerprint:key,pageCount:2})});
  return {bytes,key,box,asset};
}
async function read(bytes:Uint8Array,page:number) {
  const doc=await getDocument({data:bytes.slice(),useSystemFonts:true}).promise;
  try{return (await (await doc.getPage(page)).getTextContent()).items.map(i=>'str'in i?i.str:'').join(' ');}
  finally{await doc.destroy();}
}
function rekey(next:Uint8Array,pageCount=2){
  const prior=session().documentKey!,key=hash(next),current=writer();
  const result=rekeyPdfFlowWriterRevision(current,prior,key,pageCount,current.elements);
  expect(result).not.toBeNull();
  session().commitMutation({documentKey:key,bytes:next,pageCount});
  useWriterV2Store.setState(result!);
  publishPdfFlowRevision(key);
  expect(ownsPdfOverlayRevision(writer(),key)).toBe(true);
  expect(hasPublishedPdfFlowRevision(key)).toBe(true);
  return key;
}
afterEach(()=>{writer().clearWriterV2();session().clearDocument();});
describe('same-session ordinary Writer revision ownership',()=>{
  it.each(['paint','crop','rotate','insert'] as const)('keeps ordinary Writer data and actual PDF output after %s',async operation=>{
    const f=await fixture();
    const doc=await PDFDocument.load(f.bytes);
    if(operation==='paint')doc.getPage(0).drawText('NATIVE EDIT',{x:72,y:670});
    if(operation==='crop')doc.getPage(0).setCropBox(0,0,600,780);
    if(operation==='rotate')doc.getPage(0).setRotation(degrees(90));
    if(operation==='insert')doc.addPage([300,300]);
    const next=await doc.save();
    const original=writer().elements[0];
    const key=rekey(next,doc.getPageCount());
    expect(key).not.toBe(f.key);
    expect(writer().elements[0]).toEqual({...original,documentFingerprint:key});
    const output=await exportFlattenedWriterPdf({pdfBytes:next,elements:writer().elements});
    const text=await read(output.bytes,1);
    expect(text.match(/RETAINED WRITER/g)).toHaveLength(1);
    expect(await read(output.bytes,2)).toBe(await read(f.bytes,2));
  });
  it('retains ordinary image references and payload through three actual PDF revisions',async()=>{
    const f=await fixture(true);
    const ids=writer().elements.map(x=>x.id);
    for(let i=0;i<3;i++){
      const doc=await PDFDocument.load(session().workingBytes!);
      doc.getPage(0).drawText('REV '+i,{x:72,y:670-i*20});
      const key=rekey(await doc.save());
      expect(writer().elements.map(x=>x.id)).toEqual(ids);
      expect(writer().assetRecords[0]).toEqual({...f.asset,documentFingerprint:key});
      expect(writer().elements[1].imageAssetId).toBe(f.asset.id);
    }
  });
  it('rekeys an ordinary Writer box to a historical byte revision and back',async()=>{
    const f=await fixture();
    const doc=await PDFDocument.load(f.bytes);doc.getPage(0).drawText('NEW',{x:72,y:660});
    const next=await doc.save();rekey(next);rekey(f.bytes);rekey(next);
    expect(writer().elements[0].id).toBe(f.box.id);
    expect(writer().elements[0].plainText).toBe('RETAINED WRITER');
  });
  it.each(['foreign-key','foreign-element','foreign-asset','blank','foreign-target','missing-key'] as const)
  ('rejects incompatible transfer: %s',async fault=>{
    const f=await fixture(true),current=writer();
    const doc=await PDFDocument.load(f.bytes);doc.getPage(0).drawText('NEW',{x:72,y:660});
    const next=hash(await doc.save());
    let model=current,previous:string|null=f.key,elements=current.elements;
    if(fault==='foreign-key')model={...model,currentDocumentFingerprint:'another-document'};
    if(fault==='foreign-element')model={...model,elements:model.elements.map(x=>({...x,documentFingerprint:'another-document'}))};
    if(fault==='foreign-asset')model={...model,assetRecords:model.assetRecords.map(x=>({...x,documentFingerprint:'another-document'}))};
    if(fault==='blank')model={...model,documentMeta:createBlankWriterDocumentMeta({documentFingerprint:f.key})};
    if(fault==='foreign-target')elements=elements.map(x=>({...x,documentFingerprint:'another-document'}));
    if(fault==='missing-key')previous=null;
    expect(rekeyPdfFlowWriterRevision(model,previous,next,2,elements)).toBeNull();
    expect(writer()).toBe(current);
  });
});
