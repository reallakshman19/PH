import {describe,expect,it} from 'vitest';
import {PDFDocument,PDFName,PDFDict,PDFStream,PDFRawStream,decodePDFRawStream} from 'pdf-lib';
import * as lib from 'pdf-lib';
import {transformNativeAppearance} from './nativeAppearanceTransform';
import {readNativePdfAnnotations} from './nativeAnnotationReader';
import {writeNativePdfAnnotations} from './nativeAnnotationWriter';
import {prepareAppearanceData} from '../annotations/appearance';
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
  it('writes matched imported vector paint without changing a second root sharing the form',async()=>{
    const doc=await PDFDocument.create(),page=doc.addPage([300,400]);
    const shared=doc.context.register(doc.context.flateStream('q 1 0 0 RG 2 w 0 0 40 30 re S Q',{Type:'XObject',Subtype:'Form',BBox:[0,0,40,30],Resources:{}}));
    const refs=[20,100].map((x,i)=>doc.context.register(doc.context.obj({Type:'Annot',Subtype:'Square',P:page.ref,NM:lib.PDFString.of('square-'+i),Rect:[x,20,x+40,50],C:[1,0,0],BS:{W:2,S:'S'},AP:{N:shared}})));
    page.node.set(k('Annots'),doc.context.obj(refs));
    const bytes=await doc.save();
    const items=(await readNativePdfAnnotations(bytes)).annotations;
    const data=prepareAppearanceData(items[0],{borderColor:'#0000ff'});
    expect(data?.borderColor).toBe('#0000ff');
    const out=await writeNativePdfAnnotations(bytes,[{...items[0],data:data!}]);
    const saved=await PDFDocument.load(out.bytes),roots=saved.getPage(0).node.Annots()!;
    const paints=new Map<string,string>();
    for(let i=0;i<roots.size();i++){
      const root=roots.lookup(i,PDFDict);
      paints.set(root.lookup(k('NM'),lib.PDFString).decodeText(),read(root.lookup(k('AP'),PDFDict).lookup(k('N'),PDFStream)));
    }
    expect(paints.get('square-0')).toContain('0 0 1 RG');
    expect(paints.get('square-1')).toContain('1 0 0 RG');
  });
  it('styles an imported duplicate before first save without restyling the original',async()=>{
    const doc=await PDFDocument.create(),page=doc.addPage([300,400]);doc.addPage([300,400]);
    const form=doc.context.register(doc.context.flateStream('q 1 0 0 RG 2 w 0 0 40 30 re S Q',{Type:'XObject',Subtype:'Form',BBox:[0,0,40,30],Resources:{}}));
    page.node.set(k('Annots'),doc.context.obj([doc.context.register(doc.context.obj({Type:'Annot',Subtype:'Square',P:page.ref,NM:lib.PDFString.of('original'),Rect:[20,20,60,50],C:[1,0,0],BS:{W:2,S:'S'},AP:{N:form}}))]));
    const bytes=await doc.save(),[source]=(await readNativePdfAnnotations(bytes)).annotations;
    const data={...source.data};delete data.nativeOriginalName;
    const copy={...source,id:'copy',pageNumber:2,rect:{...source.rect,x:source.rect.x+10},
      data:{...data,nativeCopySource:{pageNumber:1,nativeName:'original',requiresSource:true},borderColor:'#0000ff'}};
    // The source model is still red and the destination owns its own paint.
    const result=await writeNativePdfAnnotations(bytes,[source,copy]);
    const reopened=(await readNativePdfAnnotations(result.bytes)).annotations;
    expect(reopened.map(a=>a.data.borderColor)).toEqual(['#ff0000','#0000ff']);
    const saved=await PDFDocument.load(result.bytes);
    const paint=(i:number)=>read(saved.getPage(i).node.Annots()!.lookup(0,PDFDict).lookup(k('AP'),PDFDict).lookup(k('N'),PDFStream));
    expect(paint(0)).toContain('1 0 0 RG');expect(paint(1)).toContain('0 0 1 RG');
  });

  it('reuses one transformed child for 512 uses in a complex shared Form graph',async()=>{
    const doc=await PDFDocument.create();
    const leaf=doc.context.register(doc.context.flateStream('q 1 0 0 RG 2 w 0 0 m 10 10 l S Q',{Type:'XObject',Subtype:'Form',BBox:[0,0,10,10],Resources:{}}));
    const forms=Object.fromEntries(Array.from({length:128},(_,i)=>['F'+i,leaf]));
    const commands=Array.from({length:512},(_,i)=>'q 1 0 0 1 '+(i%32)*12+' '+Math.floor(i/32)*12+' cm /F'+(i%128)+' Do Q').join('\n');
    const parent=doc.context.register(doc.context.flateStream(commands,{Type:'XObject',Subtype:'Form',BBox:[0,0,400,200],Resources:{XObject:forms}}));
    const root=doc.context.obj({AP:{N:parent}}) as PDFDict;
    const result=transformNativeAppearance(doc,root,{stroke:{before:[1,0,0],after:[0,0,1]}},lib);
    const edited=result.appearance.lookup(k('N'),PDFStream);
    const children=edited.dict.lookup(k('Resources'),PDFDict).lookup(k('XObject'),PDFDict);
    expect(new Set(children.keys().map(key=>children.get(key)?.toString())).size).toBe(1);
    expect(read(edited)).toBe(commands);
    expect(read(children.lookup(k('F0'),PDFStream))).toContain('0 0 1 RG');
    expect(read(doc.context.lookup(leaf,PDFStream))).toContain('1 0 0 RG');
  });

  it('resolves named device colour spaces across q/Q without changing other component setters',async()=>{
    const doc=await PDFDocument.create();
    const program='q /RGBalias CS 1 0 0 SC q /DeviceGray CS .5 SC 0 0 m 1 1 l S Q 0 1 0 SC 1 1 m 2 2 l S Q';
    const form=doc.context.register(doc.context.flateStream(program,{Type:'XObject',Subtype:'Form',BBox:[0,0,20,20],Resources:{ColorSpace:{RGBalias:'DeviceRGB'}}}));
    const root=doc.context.obj({AP:{N:form}}) as PDFDict;
    const result=transformNativeAppearance(doc,root,{stroke:{before:[1,0,0],after:[0,0,1]}},lib);
    expect(read(result.appearance.lookup(k('N'),PDFStream))).toBe(program.replace('1 0 0 SC','0 0 1 SC'));
    expect(read(doc.context.lookup(form,PDFStream))).toBe(program);
  });
  it('does not treat literal string contents or text paint as drawing style',async()=>{
    const doc=await PDFDocument.create();
    const form=doc.context.flateStream('BT /F1 12 Tf (1 0 0 RG) Tj ET',{Type:'XObject',Subtype:'Form',BBox:[0,0,10,10]});
    const root=doc.context.obj({AP:{N:doc.context.register(form)}}) as PDFDict;
    expect(()=>transformNativeAppearance(doc,root,{stroke:{before:[1,0,0],after:[0,0,1]}},lib)).toThrow(/No explicit matching/);
  });
});
