// @vitest-environment node
import * as lib from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { validateReconstructExistingTextCommandPayload, validateReplaceExistingTextCommandPayload } from '@/core/existing-text/commandValidation';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { listNativeTextSourceItems } from '@/core/existing-text/nativeTextSourceCatalog';
import { readExistingTextPageContentStreams } from '../PdfLibExistingTextContentStreams';
import { evaluateExistingTextUiCapability } from '../PdfLibExistingTextUiEvaluation';
import { applySimpleExistingTextReplacementToDocument } from '../PdfLibExistingTextReplacement';

const revision = 'reflow-test';
const replacementText = 'The new header has several more words for the drawing';
const key = lib.PDFName.of;
type Mode = 'clear' | 'drawing' | 'annotation' | 'text' | 'actual-text' | 'dark' | 'multiline' | 'rule' | 'margin';
async function fixture(mode: Mode = 'clear') {
  const doc = await lib.PDFDocument.create();
  const page = doc.addPage([360, 480]);
  const second = doc.addPage([360, 480]);
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const resources = doc.context.register(doc.context.obj({ Font: { F: font.ref } }));
  page.node.set(key('Resources'), resources);
  second.node.set(key('Resources'), resources);
  const source = 'BT /F 12 Tf 1 0 0 1 60 380 Tm (OLD HEADER) Tj ET';
  const tagged = '/Span <</ActualText (OLD HEADER)>> BDC\n' + source + '\nEMC';
  const withObstacle = mode === 'drawing' ? '140 381 10 5 re f'
    : mode === 'rule' ? '45 372 150 1 re f'
    : mode === 'margin' ? '177 382 4 2 re f'
    : mode === 'text' ? 'BT /F 12 Tf 1 0 0 1 100 380 Tm (KEEP NEARBY) Tj ET' : '';
  const initial = mode === 'dark' ? '0.2 g 0 0 360 480 re f 1 g' : '1 g 0 0 360 480 re f 0 g';
  const lines = mode === 'multiline' ? 'BT /F 12 Tf 1 0 0 1 60 365 Tm (OLD SECOND LINE) Tj ET' : '';
  const content = [initial, mode === 'actual-text' ? tagged : source, lines].join('\n');
  const firstStream = doc.context.register(doc.context.flateStream(content + '\n'));
  const fixed = '0 0 1 rg 220 300 20 15 re f\nBT /F 12 Tf 1 0 0 1 225 330 Tm (UNRELATED) Tj ET\n' + withObstacle;
  const fixedStream = doc.context.register(doc.context.flateStream(fixed));
  page.node.set(key('Contents'), doc.context.obj([firstStream, fixedStream]));
  second.node.set(key('Contents'), doc.context.register(doc.context.flateStream(
    'BT /F 12 Tf 1 0 0 1 60 380 Tm (SECOND PAGE) Tj ET')));
  if (mode === 'annotation') {
    const ref = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [100, 378, 115, 390] }));
    page.node.set(key('Annots'), doc.context.obj([ref]));
  }
  const bytes = await doc.save();
  const render = await getDocument({ data: bytes.slice() }).promise;
  const text = await (await render.getPage(1)).getTextContent();
  const spans = text.items.flatMap((item, index) => !('str' in item) ? [] : [
    buildExistingTextSpan({ revisionId: revision, pageId: 'p1', pageIndex: 0 }, {
      sourceIndex: index, text: item.str, direction: item.dir, width: item.width,
      height: item.height, transform: item.transform as [number, number, number, number, number, number],
      fontName: item.fontName, hasEol: item.hasEOL,
    }),
  ]);
  await render.destroy();
  const span = spans.find(x => x.text === 'OLD HEADER')!;
  const followingRows = mode === 'multiline' ? [spans.find(x => x.text === 'OLD SECOND LINE')!] : [];
  return { doc, bytes, span, followingRows, firstStream, fixed, fixedStream, resources };
}

async function check(mode: Mode = 'clear', widthPt = 128, heightPt = 73) {
  const value = await fixture(mode);
  const cap = await evaluateExistingTextUiCapability({
    pdfBytes: value.bytes, currentRevisionId: revision, span: value.span, replacementText,
    regionReflow: { widthPt, heightPt, followingRows: value.followingRows },
  });
  return { ...value, cap };
}

describe('explicit native-text region reflow', () => {
  it.each(['clear','drawing','rule'] as const)('uses real source-owned ASCII rows with no PDF.js direction (%s)',async mode=>{
    const v=await fixture(mode);
    const context={revisionId:revision,pageId:'p1',pageIndex:0};
    const content=await readExistingTextPageContentStreams(v.bytes,0);
    const item=listNativeTextSourceItems(content,context).find(row=>row.text==='OLD HEADER');
    if(!item)throw Error('Missing source-owned text show');
    const span=buildExistingTextSpan(context,item);
    expect(span.direction).toBeUndefined();
    expect(span.nativeSource).toBeDefined();
    const cap=await evaluateExistingTextUiCapability({pdfBytes:v.bytes,currentRevisionId:revision,span,replacementText,
      regionReflow:{widthPt:128,heightPt:73}});
    if(cap.status!=='reflow-proved')throw Error(JSON.stringify(cap));
    if(mode==='drawing')expect(cap.preview.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/paint/i)]));
    if(mode==='rule')expect(cap.preview.spacedAroundPaint).toBe(true);
    await applySimpleExistingTextReplacementToDocument(v.doc,lib,{currentRevisionId:revision,span,intent:cap.intent,provenance:cap.provenance});
    const fixed=v.doc.context.lookup(v.fixedStream);
    if(!(fixed instanceof lib.PDFRawStream))throw Error('Unrelated content stream missing');
    expect(new TextDecoder().decode(lib.decodePDFRawStream(fixed).decode())).toBe(v.fixed);
    const reopened=await getDocument({data:await v.doc.save()}).promise;
    try{
      const text=(await (await reopened.getPage(1)).getTextContent()).items.flatMap(i=>'str' in i?[i.str]:[]).join(' ').replace(/ +/g,' ').trim();
      expect(text).toBe('UNRELATED '+replacementText);
    }finally{await reopened.destroy();}
  });
  it('does not convert unknown or explicit RTL direction into native reflow authority',async()=>{
    const v=await fixture();
    const context={revisionId:revision,pageId:'p1',pageIndex:0};
    const content=await readExistingTextPageContentStreams(v.bytes,0);
    const item=listNativeTextSourceItems(content,context).find(row=>row.text==='OLD HEADER')!;
    const span=buildExistingTextSpan(context,item);
    for(const bad of [{...span,nativeSource:undefined},{...span,direction:'rtl'},{...span,text:'\u05d0\u05d1'},{...span,transform:[-12,0,0,12,60,380] as typeof span.transform}]){
      const cap=await evaluateExistingTextUiCapability({pdfBytes:v.bytes,currentRevisionId:revision,span:bad,replacementText,
        regionReflow:{widthPt:128,heightPt:73}});
      expect(cap.status).toBe('unavailable');
    }
  });
  it.each(['clear', 'multiline'] as const)('excises the old text and emits the previewed selectable lines (%s)', async mode => {
    const { doc, cap, span, fixedStream, fixed, resources } = await check(mode);
    if (cap.status !== 'reflow-proved') throw Error(JSON.stringify(cap));
    expect(cap.preview.lines.length).toBeGreaterThan(1);
    const payload = { schemaVersion: 1, span, provenance: cap.provenance, intent: cap.intent };
    expect(validateReplaceExistingTextCommandPayload(payload, revision)).toEqual([]);
    expect(validateReconstructExistingTextCommandPayload(payload, revision)).not.toEqual([]);
    await applySimpleExistingTextReplacementToDocument(doc, lib, { currentRevisionId: revision, ...payload });
    expect(doc.context.lookup(resources, lib.PDFDict).lookup(key('Font'), lib.PDFDict).keys()).toEqual([key('F')]);
    const preserved = doc.context.lookup(fixedStream);
    expect(preserved).toBeInstanceOf(lib.PDFRawStream);
    expect(new TextDecoder().decode(lib.decodePDFRawStream(preserved as lib.PDFRawStream).decode())).toBe(fixed);
    const reopened = await getDocument({ data: await doc.save() }).promise;
    try {
      const extract = async (n: number) => (await (await reopened.getPage(n)).getTextContent()).items
        .flatMap(i => 'str' in i ? [i.str] : []).join(' ').replace(/ +/g, ' ').trim();
      expect(await extract(1)).toBe('UNRELATED ' + replacementText);
      expect(await extract(2)).toBe('SECOND PAGE');
    } finally { await reopened.destroy(); }
  });

  it.each(['drawing', 'text', 'annotation', 'dark'] as const)(
    'reports nearby paint in %s without rejecting reflow', async mode => {
      const { cap } = await check(mode);
      expect(cap).toMatchObject({ status: 'reflow-proved', preview: { warnings: expect.arrayContaining([expect.any(String)]) } });
    },
  );
  it('retains tagged source when native reconstruction cannot update ActualText', async () => {
    const { cap } = await check('actual-text');
    expect(cap).toMatchObject({ status: 'unavailable', reasons: expect.arrayContaining([expect.stringMatching(/alternate text/)]) });
  });

  it('does not shrink or truncate to fit a short region', async () => {
    const { cap } = await check('clear', 128, 24);
    expect(cap).toMatchObject({ status: 'reflow-proved', preview: { warnings: expect.arrayContaining([expect.stringMatching(/height/)]) } });
  });

  it('keeps the first baseline and moves subsequent lines to clear space below a protected rule', async () => {
    const { cap } = await check('rule');
    if (cap.status !== 'reflow-proved') throw Error(JSON.stringify(cap));
    const { cap: normal } = await check('clear');
    if (normal.status !== 'reflow-proved') throw Error(JSON.stringify(normal));
    expect(cap.preview.spacedAroundPaint).toBe(true);
    expect(cap.preview.lines[0]).toEqual(normal.preview.lines[0]);
    expect(cap.preview.lines[1].baselineFromTopPt).toBeGreaterThan(normal.preview.lines[1].baselineFromTopPt);
  });

  it('allows an unrelated mark in a part of the selection that the replacement never paints', async () => {
    expect((await check('margin')).cap.status).toBe('reflow-proved');
  });

  it('grows the region to wrap around a rule', async () => {
    const { cap } = await check('rule', 128, 46);
    expect(cap).toMatchObject({ status: 'reflow-proved' });
  });

  it('retains unrelated paint when applying the reflow', async () => {
    const { doc, span, cap, firstStream } = await check();
    if (cap.status !== 'reflow-proved') throw Error(JSON.stringify(cap));
    const page = doc.getPage(0);
    const overlap = doc.context.register(doc.context.flateStream('140 381 10 5 re f'));
    page.node.lookup(key('Contents'), lib.PDFArray).push(overlap);
    await applySimpleExistingTextReplacementToDocument(doc, lib, {
      currentRevisionId: revision, span, intent: cap.intent, provenance: cap.provenance,
    });
    expect(doc.context.lookup(firstStream)).toBeInstanceOf(lib.PDFRawStream);
    expect(new TextDecoder().decode(lib.decodePDFRawStream(doc.context.lookup(overlap) as lib.PDFRawStream).decode())).toBe('140 381 10 5 re f');
  });
});
