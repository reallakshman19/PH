// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { loadArchivalFontkit } from '@/core/pdfa/lazyFontkit';
import { listNativeTextSourceItems } from '@/core/existing-text/nativeTextSourceCatalog';
import { buildExistingTextSpan, createExistingTextEditIntent } from '@/core/existing-text/model';
import { resolveIndependentTextShow } from '@/core/existing-text/independentTextShow';
import { encodeTextForFont } from '@/core/pdf-fonts';
import { inventoryNativeFont, verifiedNativeFontMetadata } from './nativeFontInventory';
import { readExistingTextPageContentStreamsFromDocument } from './PdfLibExistingTextContentStreams';
import { extractPdfFontFromPage } from './PdfLibFontExtractor';
import { planExistingTextObjectRewrite } from './PdfLibExistingTextNativeFontEdit';
import { replaceSimpleExistingTextTj } from './PdfLibExistingTextReplacement';
import { evaluateExistingTextUiCapability } from './PdfLibExistingTextUiEvaluation';

const context = { revisionId: 'font-fixture-revision', pageId: 'first', pageIndex: 0 };
const donorChars = Array.from('Zs4éøΩβ−€Å');
const labels = Array.from({ length: 10 }, (_, i) => 'AAA' + i);
type Lib = Awaited<ReturnType<typeof pdfLib>>;
let original: Uint8Array;
let lib: Lib;

beforeAll(async () => {
  lib = await pdfLib();
  const { default: data } = await import('@/core/ocr/assets/drawing-ocr-sans.ttf?inline');
  const doc = await lib.PDFDocument.create();
  doc.registerFontkit(await loadArchivalFontkit());
  const font = await doc.embedFont(lib.decodeFromBase64DataUri(data), { subset: true });
  const page = doc.addPage([612, 792]);
  const other = doc.addPage([612, 792]);
  // Real fonts, real content. Only include characters actually covered by
  // the bundled font; the test requires this specific coverage to be real.
  for (const char of donorChars) expect(font.getCharacterSet()).toContain(char.codePointAt(0));
  labels.forEach((text, i) => page.drawText(text, { font, x: 72, y: 735-i*46, size: 12 }));
  // Glyphs occur elsewhere in the same physical font resource, not the target.
  other.drawText(donorChars.join(''), { font, x: 72, y: 700, size: 12 });
  original = await doc.save();
});

async function inspect(bytes = original) {
  const doc = await lib.PDFDocument.load(bytes);
  const page = doc.getPage(0);
  const content = readExistingTextPageContentStreamsFromDocument(doc, 0, lib);
  const items = listNativeTextSourceItems(content, context);
  const resource = items[0].fontName;
  const font = extractPdfFontFromPage(page, resource, lib)!;
  const decoder = content.fontDecoders?.[resource];
  // Build inventory from the physical resource rather than PDF.js text items.
  const inventory = await inventoryNativeFont(page, resource, decoder, lib);
  if (!inventory) throw Error('Could not inspect the embedded TrueType program');
  return { doc, page, content, items, resource, font, decoder, inventory };
}

describe('verified Type0 font glyph inventory and native recovery', () => {
  it('identifies the actual embedded family and includes glyphs outside the selected show', async () => {
    const { inventory } = await inspect();
    expect(inventory.postscriptName).not.toBe('');
    expect(inventory.familyName).not.toBe('');
    for (const c of donorChars) expect([...inventory.glyphs.values()].some(g => g.text === c)).toBe(true);
  });
  // 100 independent saved-PDF mutations: ten target rows × ten donor glyphs.
  for (const label of labels) for (const character of donorChars) {
    it('preserves the source font when editing ' + label + ' with ' + character, async () => {
      const { doc, page, content, items, resource, font } = await inspect();
      const span = buildExistingTextSpan(context, items.find(item => item.text === label)!);
      const source = resolveIndependentTextShow(content, span);
      if ('reason' in source) throw Error(source.reason);
      const replacement = label.slice(0,-1) + character;
      const intent = { ...createExistingTextEditIntent(span, replacement), nativeFontEdit: true as const };
      const planned = await planExistingTextObjectRewrite(content, span, source.show.provenance, intent, font, page, lib);
      expect(planned?.runs?.every(run => run.sourceFont)).toBe(true);
      expect(planned?.embeddedFontRef).toBeUndefined();
      expect(planned?.font).toBeUndefined();
      const result = await replaceSimpleExistingTextTj({ pdfBytes: original, currentRevisionId: context.revisionId,
        span, intent, provenance: source.show.provenance });
      const after = await inspect(result.pdfBytes);
      expect(after.items.map(item => item.text)).toEqual(labels.map(text => text === label ? replacement : text));
      expect(after.items.every(item => item.fontName === resource)).toBe(true);
      expect(after.items.map(item => item.transform)).toEqual(items.map(item => item.transform));
      const secondBefore = readExistingTextPageContentStreamsFromDocument(doc, 1, lib);
      const secondAfter = readExistingTextPageContentStreamsFromDocument(after.doc, 1, lib);
      expect(secondAfter.streams.map(s => Array.from(s.decodedBytes))).toEqual(secondBefore.streams.map(s => Array.from(s.decodedBytes)));
      expect(after.page.node.Resources()?.lookupMaybe(lib.PDFName.of('Font'), lib.PDFDict)?.keys().length)
        .toBe(page.node.Resources()?.lookupMaybe(lib.PDFName.of('Font'), lib.PDFDict)?.keys().length);
    });
  }

  it('uses the same font inventory in the normal UI capability path', async () => {
    const { items } = await inspect();
    const span = buildExistingTextSpan(context, items[0]);
    const result = await evaluateExistingTextUiCapability({ pdfBytes: original, currentRevisionId: context.revisionId,
      span, replacementText: 'AAAs' });
    expect(result.status).toBe('native');
  });

  it('distinguishes real non-identity CID maps from a code-equals-glyph assumption', async () => {
    const { doc, page, resource, inventory } = await inspect();
    const key = lib.PDFName.of;
    const dict = page.node.Resources()!.lookup(key('Font'), lib.PDFDict).lookup(key(resource), lib.PDFDict);
    const child = dict.lookup(key('DescendantFonts'), lib.PDFArray).lookup(0, lib.PDFDict);
    const max = Math.max(...inventory.glyphs.keys());
    const bytes = new Uint8Array((max + 1) * 2);
    for (const [code, glyph] of inventory.glyphs) {
      bytes[code*2] = glyph.gid >> 8; bytes[code*2+1] = glyph.gid & 255;
    }
    const changed = [...inventory.glyphs.values()].find(g => g.text === 'Z')!;
    // A valid ToUnicode entry and width remain, but the physical glyph is gone.
    bytes[changed.code*2] = 0; bytes[changed.code*2+1] = 0;
    child.set(key('CIDToGIDMap'), doc.context.register(doc.context.flateStream(bytes)));
    const altered = await inspect(await doc.save());
    expect(altered.inventory.unavailableCodes).toContain(changed.code);
    expect(altered.inventory.glyphs.has(changed.code)).toBe(false);
    const verified = await verifiedNativeFontMetadata(altered.page, altered.font, altered.decoder, lib);
    expect(encodeTextForFont('Z', verified, 12)).toMatchObject({ status: 'missing-glyphs', missingCharacters: ['Z'] });
    expect(encodeTextForFont('s', verified, 12)).toHaveProperty('status', 'encodable');
  });
});
