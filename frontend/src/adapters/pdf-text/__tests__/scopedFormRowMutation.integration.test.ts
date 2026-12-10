import { evaluateExistingTextUiCapability } from '../PdfLibExistingTextUiEvaluation';
import { applySimpleExistingTextReplacementToDocument } from '../PdfLibExistingTextReplacement';
import { eraseExistingTextSpanFromDocument } from '../PdfLibExistingTextErasure';
import { createExistingTextDeleteIntent } from '@/core/existing-text/model';
import { validateReplaceExistingTextCommandPayload } from '@/core/existing-text/commandValidation';
import { describe, expect, it } from 'vitest';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { createFrameFromSpans } from '@/core/existing-text/frameGeometry';
import { nativeTextRowId } from '@/core/existing-text/nativeTextRows';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readExistingTextPageContentStreamsFromDocument } from '../PdfLibExistingTextContentStreams';
import { listNativeFormTextSourceItems } from '../nativeFormTextCatalog';
import { listScopedFormRows } from '../scopedFormRows';
import { applyNativeGlyphMutationToDocument, type NativeGlyphEdit } from '../PdfLibNativeGlyphMutation';
import { applyResizeTextFrameToDocument } from '../PdfLibExistingTextFrameReconstruction';

const context={revisionId:'scoped-row-r1',pageId:'page-one',pageIndex:0};
const patterns=['direct','nested','affine'] as const;
async function fixture(pattern:typeof patterns[number]){
  const lib=await pdfLib(),doc=await lib.PDFDocument.create();
  const page=doc.addPage([800,800]),control=doc.addPage([800,800]);
  const font=await doc.embedFont(lib.StandardFonts.Courier);
  const leaf=doc.context.register(doc.context.flateStream(
    'BT /F 12 Tf 1 0 0 1 20 140 Tm (AB CD) Tj ( EF GH) Tj 1 0 0 1 20 80 Tm (CONTROL Z) Tj ET\n',
    {Type:'XObject',Subtype:'Form',FormType:1,BBox:[0,0,360,180],Resources:{Font:{F:font.ref}}}));
  const outer=pattern==='direct'?leaf:doc.context.register(doc.context.flateStream('/Inner Do\n',{
    Type:'XObject',Subtype:'Form',FormType:1,BBox:[0,0,450,250],Resources:{XObject:{Inner:leaf}},
    Matrix:pattern==='affine'?[.9,.2,.1,1.1,10,12]:[1,0,0,1,10,5],
  }));
  const shared=doc.context.register(doc.context.flateStream('q 1 0 0 1 60 470 cm /Outer Do Q\nq 1 0 0 1 60 100 cm /Outer Do Q\n'));
  const resources=doc.context.register(doc.context.obj({XObject:{Outer:outer}}));
  for(const p of [page,control]){p.node.set(lib.PDFName.of('Contents'),shared);p.node.set(lib.PDFName.of('Resources'),resources);}
  const bytes=await doc.save(),loaded=await lib.PDFDocument.load(bytes);
  const root=readExistingTextPageContentStreamsFromDocument(loaded,0,lib);
  const rows=listScopedFormRows(loaded,lib,root,context);
  expect(rows).toHaveLength(2);
  expect(rows.every(row=>row.text==='AB CD EF GH'&&row.nativeRow?.length===2)).toBe(true);
  expect(rows[0].id).not.toBe(rows[1].id);
  return {lib,loaded,bytes,row:rows[0],sibling:rows[1],leaf,outer,shared};
}
async function read(bytes:Uint8Array,page:number){
  const doc=await getDocument({data:bytes.slice(),useSystemFonts:true}).promise;
  try{return (await (await doc.getPage(page)).getTextContent()).items.flatMap(i=>'str'in i&&i.str.trim()?
    [{text:i.str,x:i.transform[4],y:i.transform[5]}]:[]);}
  finally{await doc.destroy();}
}
describe.each(patterns)('atomic Form rows: %s',pattern=>{
  it.each(['move','delete','replace','reflow'] as const)('preserves the physical sibling and control page for %s',async operation=>{
    const f=await fixture(pattern),source=await read(f.bytes,1);
    if(operation==='reflow'){
      const frame=createFrameFromSpans([f.row],0,context.pageId,context.revisionId)!;
      const result=await applyResizeTextFrameToDocument(f.loaded,f.lib,{pageIndex:0,currentRevisionId:context.revisionId,
        intent:{schemaVersion:1,sourceRevisionId:context.revisionId,pageIndex:0,pageId:context.pageId,frame,newWidthPt:42,handle:'e'}});
      expect(result.lines.length).toBeGreaterThan(1);
    }else{
      const edit:NativeGlyphEdit=operation==='move'?{kind:'move',dxPage:10,dyPage:8}:
        operation==='delete'?{kind:'delete'}:{kind:'replace',text:'BA DC FE HG'};
      applyNativeGlyphMutationToDocument(f.loaded,f.lib,{currentRevisionId:context.revisionId,span:f.row,
        range:{start:0,end:f.row.text.length},edit});
    }
    const bytes=await f.loaded.save(),after=await read(bytes,1);
    expect(await read(bytes,2)).toEqual(await read(f.bytes,2));
    expect(after.filter(x=>x.y<350)).toEqual(source.filter(x=>x.y<350));
    const reopened=await f.lib.PDFDocument.load(bytes),prior=await f.lib.PDFDocument.load(f.bytes);
    for(const ref of [f.leaf,f.outer,f.shared]){
      const a=prior.context.lookup(ref),b=reopened.context.lookup(ref);
      if(!(a instanceof f.lib.PDFRawStream)||!(b instanceof f.lib.PDFRawStream))throw Error('Missing shared source');
      expect(f.lib.decodePDFRawStream(a).decode()).toEqual(f.lib.decodePDFRawStream(b).decode());
    }
    const runs=listNativeFormTextSourceItems(reopened,f.lib,readExistingTextPageContentStreamsFromDocument(reopened,0,f.lib),context);
    const originalRuns=listNativeFormTextSourceItems(prior,f.lib,readExistingTextPageContentStreamsFromDocument(prior,0,f.lib),context);
    const control=runs.find(x=>x.text==='CONTROL Z'&&x.transform[5]>350)!;
    expect(control.transform).toEqual(originalRuns.find(x=>x.text==='CONTROL Z'&&x.transform[5]>350)!.transform);
    const top=after.filter(x=>x.y>350).map(x=>x.text).join('').replace(/\s/g,'');
    if(operation==='delete')expect(top).toBe('CONTROLZ');
    else expect(top.match(operation==='replace'?/BADCFEHG/g:/ABCDEFGH/g)).toHaveLength(1);
    if(operation==='move'){
      for(const text of ['AB CD',' EF GH']){
        const old=originalRuns.find(x=>x.text===text&&x.transform[5]>350)!;
        const next=runs.find(x=>x.text===text&&x.transform[5]>350)!;
        expect(next.transform[4]-old.transform[4]).toBeCloseTo(10,5);
        expect(next.transform[5]-old.transform[5]).toBeCloseTo(8,5);
      }
    }
  });
});
it('rejects an altered member from a different invocation before writing any byte',async()=>{
  const f=await fixture('nested'),before=f.loaded.getPage(0).node.get(f.lib.PDFName.of('Contents'));
  const members=[f.row.nativeRow![0],f.sibling.nativeRow![1]];
  expect(()=>applyNativeGlyphMutationToDocument(f.loaded,f.lib,{currentRevisionId:context.revisionId,
    span:{...f.row,nativeRow:members,id:nativeTextRowId(members)},range:{start:0,end:f.row.text.length},edit:{kind:'delete'}})).toThrow(/row changed/);
  expect(f.loaded.getPage(0).node.get(f.lib.PDFName.of('Contents'))).toBe(before);
});
it('does not partially commit when a later replacement slot requires unobserved glyphs',async()=>{
  const f=await fixture('direct'),before=f.loaded.getPage(0).node.get(f.lib.PDFName.of('Contents'));
  expect(()=>applyNativeGlyphMutationToDocument(f.loaded,f.lib,{currentRevisionId:context.revisionId,
    span:f.row,range:{start:0,end:f.row.text.length},edit:{kind:'replace',text:'BA DC XX XX'}})).toThrow(/font recovery/);
  expect(f.loaded.getPage(0).node.get(f.lib.PDFName.of('Contents'))).toBe(before);
});

describe.each(patterns)('conventional Form row commands: %s',pattern=>{
  it('validates Check and applies a native replacement through the existing command adapter',async()=>{
    const f=await fixture(pattern);
    const assessment=await evaluateExistingTextUiCapability({pdfBytes:f.bytes,currentRevisionId:context.revisionId,
      span:f.row,replacementText:'BA DC FE HG'});
    expect(assessment.status).toBe('native');
    if(assessment.status!=='native')throw Error('Expected native row capability');
    expect(validateReplaceExistingTextCommandPayload({schemaVersion:1,span:f.row,intent:assessment.intent,
      provenance:assessment.provenance},context.revisionId)).toEqual([]);
    const result=await applySimpleExistingTextReplacementToDocument(f.loaded,f.lib,{currentRevisionId:context.revisionId,
      span:f.row,intent:assessment.intent,provenance:assessment.provenance});
    expect(result.proof.fit.atomicFragmentCount).toBe(2);
    const output=await f.loaded.save(),actual=await read(output,1),prior=await read(f.bytes,1);
    expect(actual.filter(x=>x.y<350)).toEqual(prior.filter(x=>x.y<350));
    expect(actual.filter(x=>x.y>350).map(x=>x.text).join('').replace(/\s/g,'')).toContain('BADCFEHG');
    expect(actual.filter(x=>x.y>350).map(x=>x.text).join('').replace(/\s/g,'')).not.toContain('ABCDEFGH');
    expect(await read(output,2)).toEqual(await read(f.bytes,2));
  });
  it('uses physical deletion through the existing Delete adapter without requiring visual inpaint',async()=>{
    const f=await fixture(pattern);
    const result=await eraseExistingTextSpanFromDocument(f.loaded,f.lib,{currentRevisionId:context.revisionId,
      span:f.row,intent:createExistingTextDeleteIntent(f.row,'auto')});
    expect(result.strategyApplied).toBe('native-excision');
    expect(result.details.whiteoutEmitted).toBe(false);
    const output=await f.loaded.save(),actual=await read(output,1),prior=await read(f.bytes,1);
    expect(actual.filter(x=>x.y>350).map(x=>x.text).join('').replace(/\s/g,'')).toBe('CONTROLZ');
    expect(actual.filter(x=>x.y<350)).toEqual(prior.filter(x=>x.y<350));
    expect(await read(output,2)).toEqual(await read(f.bytes,2));
  });
});
