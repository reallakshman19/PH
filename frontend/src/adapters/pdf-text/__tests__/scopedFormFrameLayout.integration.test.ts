import { describe, expect, it } from 'vitest';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { createFrameFromSpans } from '@/core/existing-text/frameGeometry';
import { nativeTextSpanId } from '@/core/existing-text/nativeTextSourceCatalog';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readExistingTextPageContentStreamsFromDocument } from '../PdfLibExistingTextContentStreams';
import { listNativeFormTextSourceItems } from '../nativeFormTextCatalog';
import { applyResizeTextFrameToDocument } from '../PdfLibExistingTextFrameReconstruction';

const context = { revisionId:'scoped-r1',pageId:'page-one',pageIndex:0 };
const patterns = ['direct','nested','affine'] as const;
async function fixture(pattern: typeof patterns[number], clipped = false) {
  const lib=await pdfLib(), doc=await lib.PDFDocument.create();
  const p=doc.addPage([800,800]), sibling=doc.addPage([800,800]);
  const font=await doc.embedFont(lib.StandardFonts.Courier);
  const leaf=doc.context.register(doc.context.flateStream(
    (clipped?'0 0 360 180 re W n\n':'')+
    'BT /F 12 Tf 1 0 0 1 20 140 Tm (ALPHA BETA GAMMA) Tj (Z) Tj 1 0 0 1 20 100 Tm (DELTA EPSILON) Tj ET\n',
    {Type:'XObject',Subtype:'Form',FormType:1,BBox:[0,0,360,180],Resources:{Font:{F:font.ref}}}
  ));
  const outer=pattern==='direct'?leaf:doc.context.register(doc.context.flateStream('/Inner Do\n',{
    Type:'XObject',Subtype:'Form',FormType:1,BBox:[0,0,450,250],Resources:{XObject:{Inner:leaf}},
    ...(pattern==='affine'?{Matrix:[.9,.2,.1,1.1,10,12]}:{Matrix:[1,0,0,1,10,5]}),
  }));
  const shared=doc.context.register(doc.context.flateStream('q 1 0 0 1 60 470 cm /Outer Do Q\nq 1 0 0 1 60 100 cm /Outer Do Q\n'));
  const resources=doc.context.register(doc.context.obj({XObject:{Outer:outer}}));
  for(const page of [p,sibling]){page.node.set(lib.PDFName.of('Contents'),shared);page.node.set(lib.PDFName.of('Resources'),resources);}
  const bytes=await doc.save(), loaded=await lib.PDFDocument.load(bytes);
  const content=readExistingTextPageContentStreamsFromDocument(loaded,0,lib);
  const spans=listNativeFormTextSourceItems(loaded,lib,content,context).map(item=>buildExistingTextSpan(context,item));
  const first=spans.find(span=>span.text==='ALPHA BETA GAMMA')!;
  const second=spans.find(span=>span.text==='DELTA EPSILON')!;
  expect(first).toBeDefined(); expect(second).toBeDefined();
  return {lib,loaded,bytes,first,second,leaf,outer,shared,spans};
}
async function read(bytes:Uint8Array,pageNumber:number){
  const doc=await getDocument({data:bytes.slice()}).promise;
  try{return (await (await doc.getPage(pageNumber)).getTextContent()).items.flatMap(item=>'str'in item&&item.str.trim()?
    [{text:item.str,x:item.transform[4],y:item.transform[5]}]:[]);}
  finally{await doc.destroy();}
}
async function resize(f:Awaited<ReturnType<typeof fixture>>,spans:typeof f.spans){
  const frame=createFrameFromSpans(spans,0,context.pageId,context.revisionId)!;
  return applyResizeTextFrameToDocument(f.loaded,f.lib,{currentRevisionId:context.revisionId,pageIndex:0,
    intent:{schemaVersion:1,sourceRevisionId:context.revisionId,pageIndex:0,pageId:context.pageId,frame,newWidthPt:90,handle:'e'}});
}
describe.each(patterns)('scope-local frame reflow: %s',pattern=>{
  it.each([false,true])('reflows selected run(s) without changing shared siblings (multi=%s)',async multi=>{
    const f=await fixture(pattern);
    const source=await read(f.bytes,1), beforeOther=await read(f.bytes,2);
    const result=await resize(f,multi?[f.first,f.second]:[f.first]);
    expect(result.lines.length).toBeGreaterThan(1);
    const output=await f.loaded.save();
    const actual=await read(output,1);
    expect(await read(output,2)).toEqual(beforeOther);
    expect(actual.filter(x=>x.y<350)).toEqual(source.filter(x=>x.y<350));
    // PDF.js may merge adjacent shows. Compare the actual physical Z show
    // in the re-opened parsed source as well as the independent reader.
    const originalZ=f.spans.find(x=>x.text==='Z'&&x.transform[5]>350)!;
    expect(originalZ).toBeDefined();
    const reopenedForCursor=await f.lib.PDFDocument.load(output);
    const newContent=readExistingTextPageContentStreamsFromDocument(reopenedForCursor,0,f.lib);
    const newZ=listNativeFormTextSourceItems(reopenedForCursor,f.lib,newContent,context)
      .find(x=>x.text==='Z'&&x.transform[5]>350)!;
    expect(newZ).toBeDefined();
    newZ.transform.forEach((value,index)=>expect(value).toBeCloseTo(originalZ.transform[index],5));
    const top=actual.filter(x=>x.y>350).map(x=>x.text).join(' ').replace(/\s/g,'');
    expect(top.match(/ALPHABETAGAMMA/g)).toHaveLength(1);
    expect(top.match(/DELTAEPSILON/g)).toHaveLength(1);
    const old=await f.lib.PDFDocument.load(f.bytes), reopened=await f.lib.PDFDocument.load(output);
    for(const ref of [f.leaf,f.outer,f.shared]){
      const prior=old.context.lookup(ref), next=reopened.context.lookup(ref);
      if(!(prior instanceof f.lib.PDFRawStream)||!(next instanceof f.lib.PDFRawStream))throw Error('Missing original stream');
      expect(f.lib.decodePDFRawStream(next).decode()).toEqual(f.lib.decodePDFRawStream(prior).decode());
    }
  });
  it('retains the original Form when an internal clip cannot be relocated',async()=>{
    const f=await fixture(pattern,true), before=f.loaded.getPage(0).node.get(f.lib.PDFName.of('Contents'));
    await expect(resize(f,[f.first])).rejects.toThrow(/clipping or graphics effects/);
    expect(f.loaded.getPage(0).node.get(f.lib.PDFName.of('Contents'))).toBe(before);
  });
  it('never redirects a stale invocation to an identical sibling',async()=>{
    const f=await fixture(pattern), before=f.loaded.getPage(0).node.get(f.lib.PDFName.of('Contents'));
    const owner={...f.first.nativeSource!,formPath:f.first.nativeSource!.formPath!.map((link,i)=>i?link:{...link,operandStart:link.operandStart+1})};
    await expect(resize(f,[{...f.first,nativeSource:owner,id:nativeTextSpanId(owner)}])).rejects.toThrow(/occurrence changed/);
    expect(f.loaded.getPage(0).node.get(f.lib.PDFName.of('Contents'))).toBe(before);
  });
});
