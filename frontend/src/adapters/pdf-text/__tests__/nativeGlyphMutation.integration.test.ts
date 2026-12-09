import { describe, expect, it } from 'vitest';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readExistingTextPageContentStreamsFromDocument } from '../PdfLibExistingTextContentStreams';
import { listNativeFormTextSourceItems } from '../nativeFormTextCatalog';
import { applyNativeGlyphMutationToDocument, inspectNativeGlyphSelection } from '../PdfLibNativeGlyphMutation';
import type { NativeGlyphEdit } from '../PdfLibNativeGlyphMutation';
import { nativeTextSpanId } from '@/core/existing-text/nativeTextSourceCatalog';

const revision='glyph-owner-r1';
const context={revisionId:revision,pageId:'page-one',pageIndex:0};
async function fixture() {
  const lib=await pdfLib(), doc=await lib.PDFDocument.create();
  const p=doc.addPage([600,800]), sibling=doc.addPage([600,800]);
  const font=await doc.embedFont(lib.StandardFonts.Courier);
  const leaf=doc.context.register(doc.context.flateStream('BT /F 12 Tf 1 0 0 1 20 60 Tm [(AB) 75 (CD) -50 (EF)] TJ (Z) Tj ET\n',{
    Type:'XObject',Subtype:'Form',FormType:1,BBox:[0,0,300,130],Resources:{Font:{F:font.ref}},
  }));
  const assembly=doc.context.register(doc.context.flateStream('/Inner Do\n',{
    Type:'XObject',Subtype:'Form',FormType:1,BBox:[0,0,300,130],Resources:{XObject:{Inner:leaf}},
  }));
  const shared=doc.context.register(doc.context.flateStream('q 1 0 0 1 80 520 cm /Outer Do Q\nq 1 0 0 1 80 240 cm /Outer Do Q\n'));
  const resources=doc.context.register(doc.context.obj({XObject:{Outer:assembly}}));
  for (const page of [p,sibling]) {page.node.set(lib.PDFName.of('Contents'),shared);page.node.set(lib.PDFName.of('Resources'),resources);}
  const bytes=await doc.save();
  const loaded=await lib.PDFDocument.load(bytes);
  const content=readExistingTextPageContentStreamsFromDocument(loaded,0,lib);
  const items=listNativeFormTextSourceItems(loaded,lib,content,context).filter(item=>item.text==='ABCDEF');
  expect(items).toHaveLength(2);
  return {lib,loaded,bytes,span:buildExistingTextSpan(context,items[0]),shared,leaf,assembly};
}
async function read(bytes:Uint8Array,index:number) {
  const doc=await getDocument({data:bytes.slice()}).promise;
  try {return (await (await doc.getPage(index)).getTextContent()).items.flatMap(x=>'str' in x?[{text:x.str,x:x.transform[4],y:x.transform[5]}]:[]);}
  finally {await doc.destroy();}
}
describe('native physical glyph mutation integration',()=>{
  it.each([
    {kind:'move',dxPage:10,dyPage:8}, {kind:'resize',scaleX:.8,scaleY:1.2},
    {kind:'delete'}, {kind:'replace',text:'AB'},
  ] satisfies NativeGlyphEdit[])('isolates one nested Form subrange for $kind',async edit=>{
    const {lib,loaded,bytes,span,shared,leaf,assembly}=await fixture();
    const inventory=inspectNativeGlyphSelection(loaded,lib,span,revision);
    expect(inventory.text).toBe('ABCDEF');
    expect(inventory.glyphs.map(g=>g.operandIndex)).toEqual([0,0,2,2,4,4]);
    const changed=applyNativeGlyphMutationToDocument(loaded,lib,{span,currentRevisionId:revision,range:{start:2,end:4},edit});
    const saved=await loaded.save();
    const before=await read(bytes,2), after=await read(saved,2);
    expect(after).toEqual(before);
    const result=await read(saved,1), original=await read(bytes,1);
    // PDF.js may insert spaces for positioned source fragments; inspect text and cursor separately.
    expect(result.map(x=>x.text).join('').replace(/\s/g,'')).toBe(changed.expectedAfter+'ZABCDEFZ');
    const old=await lib.PDFDocument.load(bytes), reopened=await lib.PDFDocument.load(saved);
    expect(reopened.getPage(1).node.get(lib.PDFName.of('Contents'))?.toString()).toBe(shared.toString());
    for(const ref of [leaf,assembly,shared]) {
      const actualStream = reopened.context.lookup(ref);
      const originalStream = old.context.lookup(ref);
      if (!(actualStream instanceof lib.PDFRawStream) || !(originalStream instanceof lib.PDFRawStream)) {
        throw new Error('The original shared PDF stream is missing or no longer a raw stream: '+ref.toString());
      }
      expect(lib.decodePDFRawStream(actualStream).decode())
        .toEqual(lib.decodePDFRawStream(originalStream).decode());
    }
    // The separate sibling invocation is unmodified, even after copy-on-write aliases.
    expect(result.filter(x=>x.y<400)).toEqual(original.filter(x=>x.y<400));
  });
  it('does not redirect a stale physical selection to an equal sibling',async()=>{
    const {lib,loaded,span}=await fixture();
    const source={...span.nativeSource!,formPath:span.nativeSource!.formPath!.map((link,i)=>i?link:{...link,operandStart:link.operandStart+1})};
    const bad={...span,nativeSource:source,id:nativeTextSpanId(source)};
    const before=loaded.getPage(0).node.get(lib.PDFName.of('Contents'));
    expect(()=>applyNativeGlyphMutationToDocument(loaded,lib,{span:bad,currentRevisionId:revision,range:{start:0,end:2},edit:{kind:'delete'}})).toThrow();
    expect(loaded.getPage(0).node.get(lib.PDFName.of('Contents'))).toBe(before);
  });
});
