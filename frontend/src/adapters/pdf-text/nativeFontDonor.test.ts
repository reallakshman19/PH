// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { loadArchivalFontkit } from '@/core/pdfa/lazyFontkit';
import { listNativeTextSourceItems } from '@/core/existing-text/nativeTextSourceCatalog';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { inventoryNativeFont } from './nativeFontInventory';
import { findNativeFontDonor } from './nativeFontDonor';
import { readExistingTextPageContentStreamsFromDocument } from './PdfLibExistingTextContentStreams';
import { evaluateExistingTextUiCapability } from './PdfLibExistingTextUiEvaluation';
import { replaceSimpleExistingTextTj } from './PdfLibExistingTextReplacement';
import { extractSourceSpans } from './__tests__/existingTextSourceFixture';

const context = { revisionId: 'donor-revision', pageId: 'first', pageIndex: 0 };
const missing = Array.from('Zs4éøΩβ−€Å');
const labels = Array.from('ABCDEFGHIJ',c=>'ABC'+c);
type Lib = Awaited<ReturnType<typeof pdfLib>>;
let lib: Lib, regular: Uint8Array, bold: Uint8Array;
let fixtureBytes: Uint8Array, donorRef: string;

async function fixture(options: {wrongStyle?:boolean; wrongName?:boolean; partial?:boolean; singleAnchor?:boolean} = {}) {
  const doc=await lib.PDFDocument.create();
  doc.registerFontkit(await loadArchivalFontkit());
  const name='SharedPlexRegular';
  const source=await doc.embedFont(regular,{subset:true,customName:name});
  const donor=await doc.embedFont(options.wrongStyle?bold:regular,{
    subset:true,customName:options.wrongName?'UnrelatedPlexRegular':name,
  });
  const page=doc.addPage([612,792]),other=doc.addPage([612,792]);
  labels.forEach((text,i)=>page.drawText(options.singleAnchor?'AAAA':text,{font:source,x:72,y:735-i*46,size:12}));
  other.drawText((options.singleAnchor?'A':'ABC')+(options.partial?missing[0]:missing.join('')),{font:donor,x:72,y:700,size:12});
  return {bytes:await doc.save(),ref:donor.ref.toString()};
}

beforeAll(async()=>{
  lib=await pdfLib();
  const [a,b]=await Promise.all([
    import('@/core/pdf-fonts/assets/ibm-plex/IBMPlexSans-Regular.ttf?inline'),
    import('@/core/pdf-fonts/assets/ibm-plex/IBMPlexSans-Bold.ttf?inline'),
  ]);
  regular=lib.decodeFromBase64DataUri(a.default); bold=lib.decodeFromBase64DataUri(b.default);
  const sample=await fixture(); fixtureBytes=sample.bytes; donorRef=sample.ref;
});
async function inspect(bytes=fixtureBytes){
  const doc=await lib.PDFDocument.load(bytes);
  const page=doc.getPage(0),content=readExistingTextPageContentStreamsFromDocument(doc,0,lib);
  const items=listNativeTextSourceItems(content,context);
  const resource=items[0]?.fontName;
  if(!resource)throw Error('No physical font resource');
  const decoder=content.fontDecoders?.[resource];
  const inventory=await inventoryNativeFont(page,resource,decoder,lib);
  if(!inventory)throw Error('No verified source inventory');
  return {doc,page,content,items,resource,decoder,inventory};
}
function streams(doc:import('pdf-lib').PDFDocument,index:number){
  return readExistingTextPageContentStreamsFromDocument(doc,index,lib).streams.map(s=>Array.from(s.decodedBytes));
}
function fontResources(doc:import('pdf-lib').PDFDocument,index:number){
  return doc.getPage(index).node.Resources()!.lookup(lib.PDFName.of('Font'),lib.PDFDict);
}

describe('document font donor recovery',()=>{
  it('proves missing glyphs are absent in the source subset and recovers them from a distinct physical font',async()=>{
    const {page,resource,decoder,inventory}=await inspect();
    for(const c of missing)expect([...inventory.glyphs.values()].some(g=>g.text===c)).toBe(false);
    const donor=await findNativeFontDonor(page,resource,decoder,missing,lib,inventory);
    expect(donor?.ref.toString()).toBe(donorRef);
    expect(donor?.anchorCount).toBeGreaterThanOrEqual(2);
    expect([...donor!.glyphs.keys()]).toEqual(missing);
  });

  for(const label of labels) for(const char of missing) {
    it('natively writes '+label+' → '+label.slice(0,-1)+char+' using the distinct embedded donor',async()=>{
      const {doc,page,items}=await inspect();
      const item=items.find(i=>i.text===label)!;
      const span=buildExistingTextSpan(context,item);
      const replacement=label.slice(0,-1)+char;
      const capability=await evaluateExistingTextUiCapability({pdfBytes:fixtureBytes,currentRevisionId:context.revisionId,span,replacementText:replacement});
      if(capability.status!=='native')throw Error(JSON.stringify(capability));
      expect(capability.nativeFit.layoutAdvisory).toContain('verified matching embedded font');
      const result=await replaceSimpleExistingTextTj({pdfBytes:fixtureBytes,currentRevisionId:context.revisionId,span,
        intent:capability.intent,provenance:capability.provenance});
      const reopened=await inspect(result.pdfBytes);
      const sourceItems=reopened.items.filter(i=>Math.abs(i.transform[5]-item.transform[5])<0.01);
      expect(sourceItems.map(i=>i.text).join('')).toBe(replacement);
      expect(sourceItems[0].fontName).toBe(item.fontName);
      expect(sourceItems[0].transform).toEqual(item.transform);
      const added=fontResources(reopened.doc,0).keys().find(k=>k.decodeText().startsWith('PDFHubEdit'));
      expect(added).toBeDefined();
      expect(fontResources(reopened.doc,0).get(added!)?.toString()).toBe(donorRef);
      expect(fontResources(reopened.doc,1).toString()).toBe(fontResources(doc,1).toString());
      expect(streams(reopened.doc,1)).toEqual(streams(doc,1));
      // No changes to other text shows, including all original font aliases.
      expect(reopened.items.filter(i=>Math.abs(i.transform[5]-item.transform[5])>=0.01).map(i=>[i.text,i.transform,i.fontName]))
        .toEqual(items.filter(i=>i!==item).map(i=>[i.text,i.transform,i.fontName]));
      for(const key of fontResources(doc,0).keys())
        expect(fontResources(reopened.doc,0).get(key)?.toString()).toBe(fontResources(doc,0).get(key)?.toString());
      // Independent PDF.js extraction, not only our parser.
      const extracted=await extractSourceSpans(result.pdfBytes,context.revisionId);
      expect(extracted.filter(i=>Math.abs(i.transform[5]-item.transform[5])<0.01).map(i=>i.text).join('')).toBe(replacement);
      expect(page.node.Resources()).toBeDefined();
    });
  }

  for(const [name,options,characters] of [
    ['same PDF face name but different physical outlines',{wrongStyle:true},['Z']],
    ['same physical style but unrelated declared face',{wrongName:true},['Z']],
    ['donor does not cover all requested characters',{partial:true},['Z','s']],
    ['insufficient shared outline evidence',{singleAnchor:true},['Z']],
  ] as const) {
    it('does not misclassify '+name+' as exact same-face recovery',async()=>{
      const sample=await fixture(options);
      const {page,resource,decoder,inventory}=await inspect(sample.bytes);
      expect(await findNativeFontDonor(page,resource,decoder,characters,lib,inventory)).toBeUndefined();
    });
  }

  it('reuses an exact donor alias instead of failing after 64 prior font edits',async()=>{
    const loaded=await inspect();
    const key=lib.PDFName.of;
    const resources=fontResources(loaded.doc,0);
    const existingSource=resources.get(key(loaded.resource))!;
    const donorResources=fontResources(loaded.doc,1);
    const donor=donorResources.entries().find(([,ref])=>ref.toString()===donorRef)?.[1];
    if(!donor)throw Error('Missing donor resource');
    for(let i=1;i<=70;i++)resources.set(key('PDFHubEdit'+i),existingSource);
    resources.set(key('ExistingDonor'),donor);
    const bytes=await loaded.doc.save();
    const before=await inspect(bytes);
    const span=buildExistingTextSpan(context,before.items[0]);
    const cap=await evaluateExistingTextUiCapability({pdfBytes:bytes,currentRevisionId:context.revisionId,span,replacementText:'ABCΩ'});
    if(cap.status!=='native')throw Error(JSON.stringify(cap));
    const result=await replaceSimpleExistingTextTj({pdfBytes:bytes,currentRevisionId:context.revisionId,span,intent:cap.intent,provenance:cap.provenance});
    const after=await inspect(result.pdfBytes);
    expect(fontResources(after.doc,0).keys().length).toBe(fontResources(before.doc,0).keys().length);
    expect(after.items.filter(i=>Math.abs(i.transform[5]-before.items[0].transform[5])<0.01).map(i=>i.fontName)).toContain('ExistingDonor');
  });

  it('retains approximate fallback when no matching donor covers an ordinary printable glyph',async()=>{
    const sample=await fixture({partial:true});
    const {items}=await inspect(sample.bytes);
    const span=buildExistingTextSpan(context,items[0]);
    const capability=await evaluateExistingTextUiCapability({pdfBytes:sample.bytes,currentRevisionId:context.revisionId,span,replacementText:'ABCs'});
    if(capability.status!=='native')throw Error(JSON.stringify(capability));
    expect(capability.nativeFit.layoutAdvisory).toContain('compatible font');
    const result=await replaceSimpleExistingTextTj({pdfBytes:sample.bytes,currentRevisionId:context.revisionId,
      span,intent:capability.intent,provenance:capability.provenance});
    const extracted=await extractSourceSpans(result.pdfBytes,context.revisionId);
    expect(extracted.filter(i=>Math.abs(i.transform[5]-items[0].transform[5])<0.01).map(i=>i.text).join('')).toBe('ABCs');
  });
});
