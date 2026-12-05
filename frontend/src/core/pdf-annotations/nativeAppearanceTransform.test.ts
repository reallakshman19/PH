import {describe,expect,it} from 'vitest';
import {PDFDocument,PDFName,PDFDict,PDFStream,PDFRawStream,decodePDFRawStream} from 'pdf-lib';
import * as lib from 'pdf-lib';
import {transformNativeAppearance} from './nativeAppearanceTransform';
const k=PDFName.of;
const read=(stream:PDFStream)=>new TextDecoder().decode(decodePDFRawStream(stream as PDFRawStream).decode());
describe('native appearance copy-on-write',()=>{
  it('edits nested vector paint and alpha while retaining the original shared graph',async()=>{
    const doc=await PDFDocument.create();
    const gs=doc.context.obj({Type:'ExtGState',CA:.5,ca:.5,BM:'Multiply'});
    const leaf=doc.context.flateStream('q /GS gs 1 0 0 RG 2 w [3 2] 0 d 0 0 m 20 20 l S 0 1 0 rg 1 1 3 3 re f Q',{Type:'XObject',Subtype:'Form',BBox:[0,0,20,20],Resources:{ExtGState:{GS:gs}}});
    const ref=doc.context.register(leaf);
    const parent=doc.context.flateStream('q /A Do Q',{Type:'XObject',Subtype:'Form',BBox:[0,0,20,20],Resources:{XObject:{A:ref}}});
    const root=doc.context.obj({AP:{N:doc.context.register(parent)}}) as PDFDict;
    const result=transformNativeAppearance(doc,root,{stroke:{before:[1,0,0],after:[0,0,1]},width:{before:2,after:4},dash:{before:[3,2],after:[1,1]},opacity:{before:.5,after:.8}},lib);
    const form=result.appearance.lookup(k('N'),PDFStream);
    const edited=form.dict.lookup(k('Resources'),PDFDict).lookup(k('XObject'),PDFDict).lookup(k('A'),PDFStream);
    expect(read(edited)).toContain('0 0 1 RG 4 w [1 1] 0 d');
    expect(read(edited)).toContain('0 1 0 rg');
    expect(read(leaf)).toContain('1 0 0 RG 2 w');
    const state=edited.dict.lookup(k('Resources'),PDFDict).lookup(k('ExtGState'),PDFDict).lookup(k('GS'),PDFDict);
    expect(state.lookup(k('CA'),lib.PDFNumber).asNumber()).toBe(.8);
    expect(gs.lookup(k('CA'),lib.PDFNumber).asNumber()).toBe(.5);
    expect(root.lookup(k('AP'),PDFDict).lookup(k('N'),PDFStream)).toBe(parent);
  });
  it('does not treat literal string contents or text paint as drawing style',async()=>{
    const doc=await PDFDocument.create();
    const form=doc.context.flateStream('BT /F1 12 Tf (1 0 0 RG) Tj ET',{Type:'XObject',Subtype:'Form',BBox:[0,0,10,10]});
    const root=doc.context.obj({AP:{N:doc.context.register(form)}}) as PDFDict;
    expect(()=>transformNativeAppearance(doc,root,{stroke:{before:[1,0,0],after:[0,0,1]}},lib)).toThrow(/No explicit matching/);
  });
});
