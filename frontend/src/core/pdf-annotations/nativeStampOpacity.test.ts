import * as lib from 'pdf-lib';
import {describe,expect,it} from 'vitest';
import {wrapImportedStampOpacity} from './nativeStampOpacity';
import {readNativePdfAnnotations} from './nativeAnnotationReader';
import {writeNativePdfAnnotations} from './nativeAnnotationWriter';
const k=lib.PDFName.of;
describe('imported image stamp opacity',()=>{
  it('retains named normal, rollover and down states and reuses shared forms',async()=>{
    const doc=await lib.PDFDocument.create();
    const form=doc.context.register(doc.context.flateStream('q 0 0 1 rg 0 0 20 10 re f Q',{Type:'XObject',Subtype:'Form',BBox:[0,0,20,10],Resources:{}}));
    const root=doc.context.obj({Subtype:'Stamp',AP:{N:{On:form,Off:form},R:form,D:form},AS:'On'});
    const first=wrapImportedStampOpacity(doc,root,1,.6,lib);
    const states=first.lookup(k('N'),lib.PDFDict);
    expect(states.get(k('On'))?.toString()).toBe(states.get(k('Off'))?.toString());
    expect(first.get(k('R'))?.toString()).toBe(first.get(k('D'))?.toString());
    expect(first.get(k('R'))?.toString()).toBe(states.get(k('On'))?.toString());
    const next=root.clone();next.set(k('AP'),first);
    const second=wrapImportedStampOpacity(doc,next,.6,.2,lib);
    const normal=second.lookup(k('N'),lib.PDFDict).lookup(k('On'),lib.PDFStream);
    const gs=normal.dict.lookup(k('Resources'),lib.PDFDict).lookup(k('ExtGState'),lib.PDFDict).lookup(k('Opacity'),lib.PDFDict);
    expect(gs.lookup(k('ca'),lib.PDFNumber).asNumber()).toBe(.2);
    expect(root.lookup(k('AP'),lib.PDFDict).get(k('R'))).toBe(form);
  });
  it('preserves the same image and isolated group across repeated editable saves',async()=>{
    const doc=await lib.PDFDocument.create(),page=doc.addPage([300,400]);
    const image=doc.context.register(doc.context.flateStream(Uint8Array.of(255,0,0),{Type:'XObject',Subtype:'Image',Width:1,Height:1,ColorSpace:'DeviceRGB',BitsPerComponent:8}));
    const art=doc.context.register(doc.context.flateStream('q 40 0 0 30 0 0 cm /Im Do Q',{Type:'XObject',Subtype:'Form',BBox:[0,0,40,30],Resources:{XObject:{Im:image}}}));
    const original=doc.context.obj({Type:'Annot',Subtype:'Stamp',NM:lib.PDFString.of('image-stamp'),Name:'Approved',Rect:[20,20,60,50],AP:{N:art}});
    page.node.set(k('Annots'),doc.context.obj([doc.context.register(original)]));
    let bytes=await doc.save();
    let groupIdentity:string|undefined;
    for(const alpha of [.6,.3,1]){
      const [item]=(await readNativePdfAnnotations(bytes)).annotations;
      bytes=(await writeNativePdfAnnotations(bytes,[{...item,data:{...item.data,opacity:alpha}}])).bytes;
      const saved=await lib.PDFDocument.load(bytes);
      const root=saved.getPage(0).node.Annots()!.lookup(0,lib.PDFDict);
      const normal=root.lookup(k('AP'),lib.PDFDict).lookup(k('N'),lib.PDFStream);
      const group=normal.dict.get(k('PDFHubStampOpacityGroup'));
      expect(group).toBeDefined();
      if(groupIdentity)expect(group!.toString()).toBe(groupIdentity);else groupIdentity=group!.toString();
      const body=saved.context.lookup(group!,lib.PDFStream).dict.lookup(k('Resources'),lib.PDFDict).lookup(k('XObject'),lib.PDFDict).lookup(k('Artwork'),lib.PDFStream);
      const embedded=body.dict.lookup(k('Resources'),lib.PDFDict).lookup(k('XObject'),lib.PDFDict).lookup(k('Im'),lib.PDFStream) as lib.PDFRawStream;
      expect([...lib.decodePDFRawStream(embedded).decode()]).toEqual([255,0,0]);
      expect(root.lookup(k('CA'),lib.PDFNumber).asNumber()).toBe(alpha);
      expect((await readNativePdfAnnotations(bytes)).annotations[0].data.opacity).toBe(alpha);
    }
    expect(()=>wrapImportedStampOpacity(doc,original,.5,.9,lib)).toThrow(/partial/);
  });
});
