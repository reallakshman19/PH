// @vitest-environment node
import { readFile } from 'node:fs/promises';
import * as lib from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { readExistingTextPageContentStreamsFromDocument } from '../PdfLibExistingTextContentStreams';
import { applySimpleExistingTextReplacementToDocument } from '../PdfLibExistingTextReplacement';
import { evaluateExistingTextUiCapability } from '../PdfLibExistingTextUiEvaluation';

const revision = 'matching-digit-synthetic';
const key = lib.PDFName.of;
const source = '01';
const next = '04';

async function fixture(mode: 'match' | 'no-donor' | 'paint' | 'actual-text' | 'donor-width' | 'tail-show') {
  const ttf = await readFile(new URL('../../../core/ocr/assets/drawing-ocr-sans.ttf', import.meta.url));
  const doc = await lib.PDFDocument.create();
  const page = doc.addPage([360, 480]);
  const donorPage = doc.addPage([360, 480]);
  const width = 1303 * 1000 / 2048;
  const fontFile = doc.context.register(doc.context.flateStream(ttf, { Length1: ttf.length }));
  function font(alt: boolean) {
    const base = key(alt ? 'SECOND+DejaVuSans' : 'FIRSTS+DejaVuSans');
    const desc = doc.context.register(doc.context.obj({
      Type: 'FontDescriptor', FontName: base, FontBBox: [-1200, -500, 1800, 1200],
      Ascent: 928, Descent: -236, CapHeight: 740, ItalicAngle: 0, StemV: 80, Flags: 32, FontFile2: fontFile,
    }));
    return doc.context.register(doc.context.obj({
      Type: 'Font', Subtype: 'TrueType', BaseFont: base, Encoding: 'WinAnsiEncoding',
      FirstChar: 48, LastChar: 52, Widths: [width, width, 0, 0, alt ? width + (mode === 'donor-width' ? 35 : 0) : 0],
      FontDescriptor: desc,
    }));
  }
  const res = doc.context.register(doc.context.obj({ Font: { TT0: font(false) } }));
  page.node.set(key('Resources'), res);
  donorPage.node.set(key('Resources'), mode === 'no-donor' ? res : doc.context.obj({ Font: { TT1: font(true) } }));
  // This is a running header artifact, not a semantic replacement-text tag.
  const tag = mode === 'actual-text'
    ? '/Artifact <</Type /Pagination /ActualText (01)>> BDC' : '/Artifact <</Type /Pagination /Subtype /Header>> BDC';
  const stream = doc.context.register(doc.context.flateStream([
    tag, 'BT /TT0 12 Tf 1 0 0 1 100 400 Tm (01) Tj',
    mode === 'tail-show' ? '(0) Tj' : '', 'ET EMC',
    mode === 'paint' ? '0 0 0 rg 108 401 3 4 re f' : '',
  ].join('\n')));
  page.node.set(key('Contents'), stream);
  const span = buildExistingTextSpan({ revisionId: revision, pageId: 'page1', pageIndex: 0 }, {
    sourceIndex: 0, text: source, direction: 'ltr', width: width * 24 / 1000, height: 12,
    transform: [12, 0, 0, 12, 100, 400], fontName: 'tt', hasEol: false,
  });
  return { doc, span, sourceRef: res };
}

describe('reuse a verified, matching embedded digit', () => {
  it('edits one real text glyph, reuses a document font and leaves the original resource dictionary untouched', async () => {
    const { doc, span, sourceRef } = await fixture('match');
    const bytes = await doc.save();
    const decision = await evaluateExistingTextUiCapability({ pdfBytes: bytes, currentRevisionId: revision, span, replacementText: next });
    if (decision.status !== 'native') throw Error(JSON.stringify(decision));
    expect(decision.nativeFit.matchingEmbeddedDigit).toBe(true);
    const result = await applySimpleExistingTextReplacementToDocument(doc, lib, {
      currentRevisionId: revision, span, intent: decision.intent, provenance: decision.provenance,
    });
    expect(result.proof.prefixBytesPreserved && result.proof.suffixBytesPreserved).toBe(true);
    const font = doc.getPage(0).node.Resources()!.lookup(key('Font'), lib.PDFDict);
    const donor = doc.getPage(1).node.Resources()!.lookup(key('Font'), lib.PDFDict);
    expect(font.get(key('PDFHubDigit1'))).toBe(donor.get(key('TT1')));
    expect(doc.context.lookup(sourceRef, lib.PDFDict).lookup(key('Font'), lib.PDFDict).keys()).toEqual([key('TT0')]);
    const out = await getDocument({ data: await doc.save() }).promise;
    try {
      const actual = (await (await out.getPage(1)).getTextContent()).items
        .flatMap(item => 'str' in item ? [item.str] : []).join('');
      expect(actual).toBe(next);
    } finally { await out.destroy(); }
  });

  it.each(['no-donor', 'donor-width'] as const)(
    'embeds a searchable substitute for a missing digit when there is no proved donor (%s)',
    async mode => {
      const { doc, span } = await fixture(mode);
      const decision = await evaluateExistingTextUiCapability({
        pdfBytes: await doc.save(), currentRevisionId: revision, span, replacementText: next,
      });
      if (decision.status !== 'native') throw Error(JSON.stringify(decision));
      expect(decision.nativeFit.bundledDigitFallback).toBe(true);
      const beforeDonor = doc.getPage(1).node.Resources()!.toString();
      await applySimpleExistingTextReplacementToDocument(doc, lib, {
        currentRevisionId: revision, span, intent: decision.intent, provenance: decision.provenance,
      });
      const saved = await doc.save();
      expect(doc.getPage(1).node.Resources()!.toString()).toBe(beforeDonor);
      const fonts = doc.getPage(0).node.Resources()!.lookup(key('Font'), lib.PDFDict);
      expect(fonts.lookup(key('PDFHubDigit1'), lib.PDFDict).get(key('ToUnicode'))).toBeDefined();
      const out = await getDocument({ data: saved }).promise;
      try {
        const chars = (await (await out.getPage(1)).getTextContent()).items.flatMap(i => 'str' in i ? [i.str] : []).join('');
        expect(chars).toBe(next);
      } finally { await out.destroy(); }
    },
  );

  it.each(['paint', 'actual-text', 'tail-show'] as const)(
    'refuses the %s negative control without altering content',
    async mode => {
      const { doc, span } = await fixture(mode);
      const bytes = await doc.save();
      const before = readExistingTextPageContentStreamsFromDocument(doc, 0, lib).streams;
      const decision = await evaluateExistingTextUiCapability({ pdfBytes: bytes, currentRevisionId: revision, span, replacementText: next });
      expect(decision.status).toBe('unavailable');
      expect(readExistingTextPageContentStreamsFromDocument(doc, 0, lib).streams).toEqual(before);
    },
  );

  it('rejects a checked edit at apply time if a new mark overlaps the replacement', async () => {
    const { doc, span } = await fixture('match');
    const decision = await evaluateExistingTextUiCapability({ pdfBytes: await doc.save(), currentRevisionId: revision, span, replacementText: next });
    if (decision.status !== 'native') throw Error(JSON.stringify(decision));
    const page = doc.getPage(0);
    const content = page.node.get(key('Contents'))!;
    const mark = doc.context.register(doc.context.flateStream('0 0 0 rg 108 401 3 4 re f'));
    page.node.set(key('Contents'), doc.context.obj([content, mark]));
    const before = readExistingTextPageContentStreamsFromDocument(doc, 0, lib).streams;
    await expect(applySimpleExistingTextReplacementToDocument(doc, lib, {
      currentRevisionId: revision, span, intent: decision.intent, provenance: decision.provenance,
    })).rejects.toThrow();
    expect(readExistingTextPageContentStreamsFromDocument(doc, 0, lib).streams).toEqual(before);
  });
});
