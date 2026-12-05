import {describe,expect,it} from 'vitest';
import {PDFDocument,PDFName,PDFDict,PDFStream,PDFRawStream,decodePDFRawStream} from 'pdf-lib';
import {flattenNativePdfAnnotations} from './flattenNativePdfAnnotations';
describe('native Polygon and Ink fallback',()=>{
 it('flattens native paths without changing the source or substituting geometry',async()=>{
  const doc=await PDFDocument.create(),page=doc.addPage([300,400]);
  const refs=[
   {Type:'Annot',Subtype:'Polygon',Rect:[10,20,90,80],Vertices:[10,20,80,20,70,70],C:[1,0,0],IC:[0,1,0],BS:{W:2}},
   {Type:'Annot',Subtype:'Ink',Rect:[100,20,200,80],InkList:[[110,30,130,60,170,30],[110,60,180,60]],C:[0,0,1],BS:{W:3}},
  ].map(v=>doc.context.register(doc.context.obj(v)));
  page.node.set(PDFName.of('Annots'),doc.context.obj(refs));
  const bytes=await doc.save(),flat=await PDFDocument.load(await flattenNativePdfAnnotations(bytes));
  const forms=flat.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'),PDFDict);
  const paints=forms.keys().map(k=>new TextDecoder().decode(decodePDFRawStream(forms.lookup(k,PDFStream) as PDFRawStream).decode()));
  expect(paints.some(p=>p.includes('10 20 m\n80 20 l\n70 70 l\nh\nB'))).toBe(true);
  expect(paints.some(p=>p.includes('110 30 m\n130 60 l\n170 30 l\nS\n110 60 m\n180 60 l\nS'))).toBe(true);
  expect(flat.getPage(0).node.Annots()).toBeUndefined();
  expect((await PDFDocument.load(bytes)).getPage(0).node.Annots()?.size()).toBe(2);
 });
});
