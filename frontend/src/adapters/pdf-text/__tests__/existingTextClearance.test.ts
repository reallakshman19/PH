// @vitest-environment node
import { readFile } from 'node:fs/promises';
import * as pdfLib from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { validateReplaceExistingTextCommandPayload } from '@/core/existing-text/commandValidation';
import { getExistingTextPageProgram } from '@/core/existing-text/existingTextPageProgram';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { readExistingTextPageContentStreamsFromDocument } from '../PdfLibExistingTextContentStreams';
import {
  applyNativeExistingTextLinesToDocument, applyNativeExistingTextMoveToDocument,
  applySimpleExistingTextReplacementToDocument,
} from '../PdfLibExistingTextReplacement';
import { evaluateExistingTextUiCapability } from '../PdfLibExistingTextUiEvaluation';

const clearFixture = new URL('../../../../../validation/existing-text/fixtures/clear-input.pdf', import.meta.url);
const sourceClip = '40 560 500 90 re W* n';
const revision = 'proof-revision';
const span = buildExistingTextSpan({ revisionId: revision, pageId: 'page-2', pageIndex: 1 }, {
  sourceIndex: 1, text: 'TAG.', direction: 'ltr', width: 25.668456, height: 11,
  transform: [11, 0, 0, 11, 60, 600], fontName: 'g_d0_f2', hasEol: true,
});

async function compositeDrawing(paint?: 'edge' | 'form' | 'duplicate', joinOverlap = 0, positioningSpace = false, positioningGap?: number) {
  const doc = await pdfLib.PDFDocument.load(await readFixture());
  const page = doc.getPage(1);
  const decoder = readExistingTextPageContentStreamsFromDocument(doc, 1, pdfLib).fontDecoders?.['F2+0'];
  if (!decoder) throw new Error('The fixture must have a bound TrueType font');
  const advance = (text: string) => Array.from(text).reduce((width, character) => {
    const entry = Array.from(decoder.toUnicode).find(([, value]) => value === character);
    if (!entry) throw new Error(`Character ${character} is missing from the fixture`);
    return width + decoder.widths.get(entry[0])! * 11;
  }, 0);
  const spaceX = 60 + advance('A.') - joinOverlap;
  const bodyX = spaceX + (positioningGap ?? advance(' ') + 0.75);
  const right = bodyX + advance('TAG.') + 0.77;
  const textShow = (x: number, y: number, show: string) => `BT /F2+0 11 Tf 1 0 0 1 ${x} ${y} Tm ${show} ET`;
  const body = textShow(bodyX, 600, '[(TA) -70 (G.)] TJ');
  const name = pdfLib.PDFName.of;
  page.node.Resources()?.set(name('ExtGState'), doc.context.obj({ Opaque: { Type: 'ExtGState', BM: 'Normal', CA: 1, ca: 1 } }));
  if (paint === 'form') {
    const form = doc.context.register(doc.context.flateStream('0 0 2 10 re f', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 2, 10], Matrix: [1, 0, 0, 1, right + 2, 596],
    }));
    page.node.Resources()?.set(name('XObject'), doc.context.obj({ Mark: form }));
  }
  const streamPrograms = [
    ['q', '/Opaque gs', sourceClip, '0.75 w 40 562 500 86 re S',
      textShow(60, 620, '(KEEP ROW ABOVE) Tj'), textShow(60, 600, '(A.) Tj'),
      ...(positioningSpace ? [] : [textShow(spaceX, 600, '( ) Tj')])],
    [body, ...(paint === 'duplicate' ? [body] : []), textShow(60, 580, '(KEEP ROW BELOW) Tj'),
      ...(paint === 'edge' ? [`${right + 2} 596 250 20 re S`] : []),
      ...(paint === 'form' ? ['/Mark Do'] : []), 'Q'],
  ];
  const refs = streamPrograms.map((lines) => doc.context.register(doc.context.flateStream(lines.join('\n') + '\n')));
  page.node.set(name('Contents'), doc.context.obj(refs));
  const row = buildExistingTextSpan(span, { ...span, text: 'A. TAG.', width: right - 60, height: 11 });
  return { doc, row };
}

async function inspectRow(doc: pdfLib.PDFDocument, row: typeof span, replacementText: string) {
  return evaluateExistingTextUiCapability({
    pdfBytes: await doc.save(), currentRevisionId: revision, span: row, replacementText,
  });
}

function readPage(doc: pdfLib.PDFDocument) {
  return readExistingTextPageContentStreamsFromDocument(doc, 1, pdfLib);
}

describe('a visible text row composed of multiple PDF text shows', () => {
  it('matches the PDF.js-visible row when a positioned join contributes a space without a PDF glyph', async () => {
    const { doc } = await compositeDrawing(undefined, 0, true);
    const before = readPage(doc);
    const pdf = await getDocument({ data: await doc.save() }).promise;
    try {
      const page = await pdf.getPage(2);
      const items = (await page.getTextContent()).items;
      const row = items.flatMap((item, sourceIndex) =>
        'str' in item && item.str === 'A. TAG.'
          ? [buildExistingTextSpan(span, {
            sourceIndex, text: item.str, width: item.width, height: item.height,
            transform: [item.transform[0], item.transform[1], item.transform[2], item.transform[3], item.transform[4], item.transform[5]],
            direction: item.dir, hasEol: item.hasEOL, fontName: item.fontName,
          })] : [])[0];
      expect(row).toBeDefined();
      const capability = await inspectRow(doc, row, 'A. TAG');
      if (capability.status !== 'native') throw new Error(`Expected native edit: ${JSON.stringify(capability)}`);
      expect(capability.intent.sourceFragment).toEqual({ start: 3, end: 7 });
      expect(capability.provenance.decodedText).toBe('TAG.');
      await applySimpleExistingTextReplacementToDocument(doc, pdfLib, {
        currentRevisionId: revision, span: row, intent: capability.intent, provenance: capability.provenance,
      });
      expect(readPage(doc).streams[0]).toEqual(before.streams[0]);
      const decode = new TextDecoder();
      expect(decode.decode(readPage(doc).streams[1].decodedBytes)).toBe(
        decode.decode(before.streams[1].decodedBytes).replace('[(TA) -70 (G.)] TJ', '[(TA) -70 <47>] TJ'),
      );
      const reopened = await getDocument({ data: await doc.save() }).promise;
      try {
        const after = (await (await reopened.getPage(2)).getTextContent()).items;
        expect(after.flatMap((item) => 'str' in item && item.str ? [item.str] : [])).toEqual([
          'KEEP ROW ABOVE', 'A. TAG', 'KEEP ROW BELOW',
        ]);
      } finally {
        await reopened.destroy();
      }
    } finally {
      await pdf.destroy();
    }
  });

  it.each([0.2, 7])('does not interpret a %.1f pt join as a positioned word space', async (gap) => {
    const { doc, row } = await compositeDrawing(undefined, 0, true, gap);
    expect(await inspectRow(doc, row, 'A. TAG')).toMatchObject({
      status: 'unavailable', reasons: expect.arrayContaining([expect.stringMatching(/unique sequence/)]),
    });
  });

  async function applyRowAndCheckNonTargets(doc: pdfLib.PDFDocument, row: typeof span, replacementText: string) {
    const capability = await inspectRow(doc, row, replacementText);
    if (capability.status !== 'native') throw new Error(JSON.stringify(capability));
    const before = getExistingTextPageProgram(readPage(doc))!;
    await applySimpleExistingTextReplacementToDocument(doc, pdfLib, {
      currentRevisionId: revision, span: row, intent: capability.intent, provenance: capability.provenance,
    });
    const saved = await pdfLib.PDFDocument.load(await doc.save());
    const after = getExistingTextPageProgram(readPage(saved))!;
    const nearby = (program: typeof before) => program.shows.filter(item => item.text.startsWith('KEEP ROW'))
      .map(item => [item.text, item.renderMatrix]);
    expect(nearby(after)).toEqual(nearby(before));
    const raw = readPage(saved).streams.map(entry => new TextDecoder().decode(entry.decodedBytes)).join('');
    expect(raw).toContain(sourceClip);
    expect(raw).toContain('0.75 w 40 562 500 86 re S');
    const pdf = await getDocument({ data: await saved.save() }).promise;
    try {
      const { items } = await (await pdf.getPage(2)).getTextContent();
      const edited = items.flatMap(item => 'str' in item ? [item.str] : []).join('').replace(/\s/g, '');
      expect(edited).toBe(`KEEPROWABOVE${replacementText.replace(/\s/g, '')}KEEPROWBELOW`);
    } finally { await pdf.destroy(); }
    return { capability, raw };
  }

  it.each(['A.TAG.', 'T. TAG'])('rewrites an edit spanning fragments without displacing adjacent rows (%s)', async (replacementText) => {
    const { doc, row } = await compositeDrawing(undefined, 0, true);
    const { capability } = await applyRowAndCheckNonTargets(doc, row, replacementText);
    expect(capability.intent.rowRewrite).toBeDefined();
  });

  it('commits two fixed-slot fragments across physical streams as one checked edit', async () => {
    const { doc, row } = await compositeDrawing(undefined, 0, true);
    const draft = 'T. TAT.';
    const capability = await inspectRow(doc, row, draft);
    if (capability.status !== 'native') throw Error(JSON.stringify(capability));
    const { intent, provenance } = capability;
    expect(intent.sourceFragments).toEqual([{ start: 0, end: 2 }, { start: 3, end: 7 }]);
    expect(capability.nativeFit.atomicFragmentCount).toBe(2);
    const payload = { schemaVersion: 1, span: row, intent, provenance };
    expect(validateReplaceExistingTextCommandPayload(payload, revision)).toEqual([]);
    const before = readPage(doc).streams;
    const bad = { ...intent, sourceFragments: [{ start: 0, end: 2 }, { start: 2, end: 7 }] };
    await expect(applySimpleExistingTextReplacementToDocument(doc, pdfLib, {
      ...payload, intent: bad, currentRevisionId: revision,
    })).rejects.toThrow();
    expect(readPage(doc).streams).toEqual(before);
    // Matching range hints and a valid first fragment do not authorize a
    // second replacement that changed after analysis or no longer fits.
    await expect(applySimpleExistingTextReplacementToDocument(doc, pdfLib, {
      ...payload, intent: { ...intent, replacementText: 'T. WWWW' }, currentRevisionId: revision,
    })).rejects.toThrow();
    expect(readPage(doc).streams).toEqual(before);
    const result = await applySimpleExistingTextReplacementToDocument(doc, pdfLib, { ...payload, currentRevisionId: revision });
    expect(result.proof.sourceFragments).toEqual(intent.sourceFragments);
    const saved = await getDocument({ data: await doc.save() }).promise;
    try {
      const lines = (await (await saved.getPage(2)).getTextContent()).items.flatMap(i => 'str' in i ? [i.str] : []);
      expect(lines.join(' ')).toContain(draft);
      expect(lines).toContain('KEEP ROW ABOVE');
      expect(lines).toContain('KEEP ROW BELOW');
    } finally { await saved.destroy(); }
  });

  it('uses a source-row rewrite when the second fragment cannot fit its original slot', async () => {
    const { doc, row } = await compositeDrawing(undefined, 0, true);
    const { capability } = await applyRowAndCheckNonTargets(doc, row, 'T. WWWW');
    expect(capability.intent.rowRewrite).toBeDefined();
    expect(capability.intent.sourceFragments).toBeUndefined();
  });

  it('widens only the final fragment, keeping its original TJ spacing and the other stream bytes', async () => {
    const { doc, row } = await compositeDrawing();
    const before = readPage(doc);
    const capability = await inspectRow(doc, row, 'A. TAG...');
    if (capability.status !== 'native') throw new Error(`Expected native edit: ${JSON.stringify(capability)}`);
    expect(capability.intent).toMatchObject({ expectedText: row.text, replacementText: 'A. TAG...', sourceFragment: { start: 3, end: 7 } });
    expect(capability.nativeFit.letterSpacingReductionPt).toBeUndefined();
    expect(capability.provenance).toMatchObject({ decodedText: 'TAG.', operator: 'TJ', streamIndex: 1 });
    const payload = { schemaVersion: 1, span: row, intent: capability.intent, provenance: capability.provenance };
    expect(validateReplaceExistingTextCommandPayload(payload, revision)).toEqual([]);
    const badIntent = { ...capability.intent, sourceFragment: { start: 0, end: 2 } };
    await expect(applySimpleExistingTextReplacementToDocument(doc, pdfLib, {
      ...payload, intent: badIntent, currentRevisionId: revision,
    })).rejects.toThrow();
    expect(readPage(doc).streams).toEqual(before.streams);

    await applySimpleExistingTextReplacementToDocument(doc, pdfLib, { ...payload, currentRevisionId: revision });
    const after = readPage(doc);
    expect(after.streams[0]).toEqual(before.streams[0]);
    const decode = new TextDecoder();
    expect(decode.decode(after.streams[1].decodedBytes)).toBe(
      decode.decode(before.streams[1].decodedBytes).replace('[(TA) -70 (G.)] TJ', '[(TA) -70 (G.) <2e2e>] TJ'),
    );
  });

  it('accepts tiny PDF rounding between matched fragments without moving or rewriting the other shows', async () => {
    const { doc, row } = await compositeDrawing(undefined, 0.08);
    const before = readPage(doc);
    const capability = await inspectRow(doc, row, 'A. TAG');
    if (capability.status !== 'native') throw new Error(`Expected a proved fragment: ${JSON.stringify(capability)}`);
    expect(capability.intent.sourceFragment).toEqual({ start: 3, end: 7 });
    await applySimpleExistingTextReplacementToDocument(doc, pdfLib, {
      currentRevisionId: revision, span: row, intent: capability.intent, provenance: capability.provenance,
    });
    const after = readPage(doc);
    expect(after.streams[0]).toEqual(before.streams[0]);
    const text = new TextDecoder();
    expect(text.decode(after.streams[1].decodedBytes)).toBe(
      text.decode(before.streams[1].decodedBytes).replace('[(TA) -70 (G.)] TJ', '[(TA) -70 <47>] TJ'),
    );
  });

  it('still blocks an overlapping join beyond the rounding bound', async () => {
    const { doc, row } = await compositeDrawing(undefined, 0.3);
    expect(await inspectRow(doc, row, 'A. TAG')).toMatchObject({
      status: 'unavailable',
      reasons: expect.arrayContaining([expect.stringMatching(/unique sequence/)]),
    });
  });

  it.each(['edge', 'form'] as const)('preserves a nearby drawing %s during advisory expansion', async (paint) => {
    const { doc, row } = await compositeDrawing(paint);
    const before = readPage(doc).streams.map(entry => new TextDecoder().decode(entry.decodedBytes)).join('');
    const { capability, raw } = await applyRowAndCheckNonTargets(doc, row, 'A. TAG...');
    expect(capability.nativeFit.layoutAdvisory).toBeDefined();
    const drawing = paint === 'form' ? '/Mark Do' : before.match(/[^\n]+596 250 20 re S/)![0];
    expect(raw).toContain(drawing);
  });

  it('preserves paragraph line placement and declines a draft spanning two fragments atomically', async () => {
    const { doc, row } = await compositeDrawing();
    const before = readPage(doc);
    const commit = (edits: Array<{ span: typeof span; replacementText: string }>) => applyNativeExistingTextLinesToDocument(doc, pdfLib, {
      pageIndex: 1, currentRevisionId: revision, edits,
    });
    await expect(commit([{ span: row, replacementText: 'A. TAG' }, { span: row, replacementText: 'T. TAG' }]))
      .rejects.toThrow(/Change one text fragment at a time/);
    expect(readPage(doc).streams).toEqual(before.streams);
    await commit([{ span: row, replacementText: 'A. TAG' }]);
    expect(readPage(doc).streams[0]).toEqual(before.streams[0]);
    const decode = new TextDecoder();
    expect(decode.decode(readPage(doc).streams[1].decodedBytes)).toBe(
      decode.decode(before.streams[1].decodedBytes).replace('[(TA) -70 (G.)] TJ', '[(TA) -70 <47>] TJ'),
    );
    expect(getExistingTextPageProgram(readPage(doc))?.shows.map(({ text }) => text)).toEqual([
      'KEEP ROW ABOVE', 'A.', ' ', 'TAG', 'KEEP ROW BELOW',
    ]);
  });

  it('moves all three selected shows across physical streams and keeps nearby lines in place', async () => {
    const { doc, row } = await compositeDrawing();
    const before = getExistingTextPageProgram(readPage(doc))!.shows;
    applyNativeExistingTextMoveToDocument(doc, pdfLib, { span: row, dx: 40, dy: 2 });
    const after = getExistingTextPageProgram(readPage(doc))!.shows;
    expect(after.map(({ text }) => text)).toEqual(before.map(({ text }) => text));
    after.forEach(({ renderMatrix }, index) => {
      const moved = index >= 1 && index <= 3;
      expect(renderMatrix[4]).toBeCloseTo(before[index].renderMatrix[4] + (moved ? 40 : 0), 8);
      expect(renderMatrix[5]).toBeCloseTo(before[index].renderMatrix[5] + (moved ? 2 : 0), 8);
    });
  });

  it('refuses every fragment when a move would cross the active PDF clip', async () => {
    const { doc, row } = await compositeDrawing();
    const before = readPage(doc);
    expect(() => applyNativeExistingTextMoveToDocument(doc, pdfLib, { span: row, dx: -42, dy: 0 }))
      .toThrow(/clip boundary/);
    expect(readPage(doc).streams).toEqual(before.streams);
  });

  it('refuses to move any fragment when the row has an overlapping duplicate show', async () => {
    const { doc, row } = await compositeDrawing('duplicate');
    const before = readPage(doc);
    expect(() => applyNativeExistingTextMoveToDocument(doc, pdfLib, { span: row, dx: 40, dy: 0 }))
      .toThrow(/Another PDF text show overlaps the selected row/);
    expect(readPage(doc).streams).toEqual(before.streams);
  });
});

async function readFixture() {
  return new Uint8Array(await readFile(clearFixture));
}

function inspect(bytes: Uint8Array) {
  return evaluateExistingTextUiCapability({
    pdfBytes: bytes, currentRevisionId: revision, span, replacementText: 'TAGS.',
  });
}

function updateClip(document: pdfLib.PDFDocument, clip: string) {
  const original = readExistingTextPageContentStreamsFromDocument(document, 1, pdfLib);
  const entry = original.streams.find((stream) => new TextDecoder().decode(stream.decodedBytes).includes(sourceClip));
  if (!entry) throw new Error('Expected the calibrated clip in a source stream');
  const contents = document.getPage(1).node.Contents();
  if (!(contents instanceof pdfLib.PDFArray)) throw new Error('Expected the content stream array');
  const ref = contents.get(entry.streamIndex);
  if (!(ref instanceof pdfLib.PDFRef)) throw new Error('Expected an indirect source stream');
  const updated = new TextDecoder().decode(entry.decodedBytes).replace(sourceClip, clip);
  document.context.assign(ref, document.context.flateStream(updated));
}

describe('native width expansion on clipped drawings', () => {
  const lineRectangle = '40 560 m 540 560 l 540 650 l 40 650 l';
  const frame = '40 562 m 540 562 l 540 648 l 40 648 l';

  it.each([
    `${lineRectangle} W* n`,
    `${lineRectangle} h W n`,
    `${sourceClip} 0.75 w ${frame} h S`,
    `${sourceClip} 0.75 w ${frame} s`,
  ])('edits a clear row within an exact line-defined rectangle (%s)', async (path) => {
    const doc = await pdfLib.PDFDocument.load(await readFixture());
    updateClip(doc, path);
    const checked = await inspect(await doc.save());
    if (checked.status !== 'native') throw new Error(`Expected the native edit: ${JSON.stringify(checked)}`);
    expect(checked.nativeFit.expansionClearance).toBe('proved');
    expect(checked.nativeFit.letterSpacingReductionPt).toBeUndefined();
    const before = readPage(doc);
    await applySimpleExistingTextReplacementToDocument(doc, pdfLib, {
      currentRevisionId: revision, span, intent: checked.intent, provenance: checked.provenance,
    });
    const after = readPage(doc);
    const decode = new TextDecoder();
    const streamIndex = checked.provenance.streamIndex;
    expect(after.streams.filter((entry) => entry.streamIndex !== streamIndex))
      .toEqual(before.streams.filter((entry) => entry.streamIndex !== streamIndex));
    const stream = before.streams[streamIndex].decodedBytes;
    const actual = after.streams[streamIndex].decodedBytes;
    const { start, end } = checked.provenance.operandRange;
    expect(decode.decode(actual.slice(0, start))).toBe(decode.decode(stream.slice(0, start)));
    expect(decode.decode(actual).endsWith(decode.decode(stream.slice(end)))).toBe(true);
  });

  it.each([
    ['edge crossing', '40 560 m 87 560 l 87 650 l 40 650 l W* n', /clip boundary/],
    ['skew edge', '40 560 m 540 560 l 538 650 l 40 650 l W* n', /clip around/],
    ['crossed corners', '40 560 m 540 650 l 540 560 l 40 650 l h W* n', /clip around/],
  ])('routes a clipped expansion away from the native writer (%s)', async (_kind, path, message) => {
    const doc = await pdfLib.PDFDocument.load(await readFixture());
    updateClip(doc, path);
    expect(await inspect(await doc.save())).toMatchObject({
      status: 'unavailable', reasons: expect.arrayContaining([expect.stringMatching(message)]),
    });
  });

  it('retains filled frame paint while allowing an advisory native edit', async () => {
    const doc = await pdfLib.PDFDocument.load(await readFixture());
    const path = `${sourceClip} 0.75 w ${frame} h B`;
    updateClip(doc, path);
    const checked = await inspect(await doc.save());
    if (checked.status !== 'native') throw new Error(JSON.stringify(checked));
    expect(checked.nativeFit.expansionClearance).toBeUndefined();
    await applySimpleExistingTextReplacementToDocument(doc, pdfLib, {
      currentRevisionId: revision, span, intent: checked.intent, provenance: checked.provenance,
    });
    const decoded = readPage(doc).streams.map(entry => new TextDecoder().decode(entry.decodedBytes)).join('');
    expect(decoded).toContain(path);
    expect(decoded).not.toContain('(TAG.) Tj');
  });

  it.each([
    ['even-odd hole', '40 560 500 90 re 90 597 20 17 re W* n', 'blocked'],
    ['same-direction winding fill', '40 560 500 90 re 90 597 20 17 re W n', 'native'],
    ['clip restored by Q', 'q 61 597 26 17 re W* n Q 40 560 500 90 re W* n', 'native'],
    ['nested clip cuts off the tail', '40 560 500 90 re W* n 60 590 30 22 re W n', 'blocked'],
  ])('%s respects the active clip and fill rule', async (_name, clip, expected) => {
    const doc = await pdfLib.PDFDocument.load(await readFixture());
    updateClip(doc, clip);
    const capability = await inspect(await doc.save());
    if (expected === 'native') {
      expect(capability).toMatchObject({ status: 'native', nativeFit: { status: 'fits' } });
      if (capability.status !== 'native') throw new Error('Expected native fit');
      expect(capability.nativeFit.letterSpacingReductionPt).toBeUndefined();
    } else {
      expect(capability).toMatchObject({ status: 'unavailable', reasons: expect.arrayContaining([
        expect.stringMatching(/text clip boundary limits/),
      ]) });
    }
  });

  it.each([
    ['verified space', '( ) Tj', 'plain', 'native'],
    ['space in a TJ array', '[<20> -10 ( )] TJ', 'plain', 'native'],
    ['visible glyph', '(A) Tj', 'plain', 'advisory'],
    ['encoding can remap space', '( ) Tj', 'remapped', 'advisory'],
    ['embedded program paints space', '( ) Tj', 'spaceHasInk', 'advisory'],
  ] as const)('distinguishes %s from empty ink', async (_name, neighbor, fontKind, expected) => {
    const doc = await pdfLib.PDFDocument.load(await readFixture());
    const page = doc.getPage(1);
    const name = pdfLib.PDFName.of;
    const font = page.node.Resources()!.lookup(name('Font'), pdfLib.PDFDict)
      .lookup(name('F2+0'), pdfLib.PDFDict);
    const descriptor = font.lookup(name('FontDescriptor'), pdfLib.PDFDict);
    descriptor.set(name('Flags'), pdfLib.PDFNumber.of(32));
    font.set(name('Encoding'), fontKind === 'remapped'
      ? doc.context.obj({ BaseEncoding: 'WinAnsiEncoding', Differences: [32, 'A'] })
      : name('WinAnsiEncoding'));
    if (fontKind === 'spaceHasInk') {
      const original = descriptor.lookup(name('FontFile2'));
      if (!(original instanceof pdfLib.PDFRawStream)) throw new Error('Expected an embedded TrueType fixture');
      const bytes = Uint8Array.from(pdfLib.decodePDFRawStream(original).decode());
      // This authored fixture has a single Macintosh format-6 cmap. Point
      // code 32 at the visible A outline rather than removing its width.
      const sfnt = new DataView(bytes.buffer);
      const entry = Array.from({ length: sfnt.getUint16(4) }, (_, i) => 12 + 16 * i)
        .find((pos) => String.fromCharCode(...bytes.subarray(pos, pos + 4)) === 'cmap');
      expect(entry).toBeDefined();
      const cmap = sfnt.getUint32(entry! + 8);
      const subtable = cmap + sfnt.getUint32(cmap + 8);
      expect(sfnt.getUint16(subtable)).toBe(6);
      const first = sfnt.getUint16(subtable + 6);
      const glyphs = subtable + 10;
      const aGlyph = sfnt.getUint16(glyphs + (65 - first) * 2);
      expect(aGlyph).toBeGreaterThan(0);
      sfnt.setUint16(glyphs + (32 - first) * 2, aGlyph);
      descriptor.set(name('FontFile2'), doc.context.register(doc.context.flateStream(bytes, { Length1: bytes.length })));
    }
    const content = readPage(doc);
    const target = content.streams.find((stream) => new TextDecoder().decode(stream.decodedBytes).includes('(TAG.) Tj'))!;
    const originalProgram = new TextDecoder().decode(target.decodedBytes);
    const program = originalProgram.replace(/\(TAG\.\) Tj T\* ET/, `(TAG.) Tj T* ET
BT /F2+0 11 Tf 1 0 0 1 86 600 Tm ${neighbor} ET`);
    expect(program).not.toBe(originalProgram);
    const contents = page.node.Contents() as pdfLib.PDFArray;
    const ref = contents.get(target.streamIndex) as pdfLib.PDFRef;
    doc.context.assign(ref, doc.context.flateStream(program));

    const result = await inspectRow(doc, span, 'TAG.....');
    expect(result.status).toBe('native');
    if (result.status === 'native') {
      expect(result.nativeFit.expansionClearance).toBe(expected === 'native' ? 'proved' : undefined);
      if (expected === 'advisory') expect(result.nativeFit.layoutAdvisory).toBeTruthy();
      await applySimpleExistingTextReplacementToDocument(doc, pdfLib, {
        currentRevisionId: revision, span, intent: result.intent, provenance: result.provenance,
      });
      const written = new TextDecoder().decode(readPage(doc).streams[target.streamIndex].decodedBytes);
      expect(written).toContain(`86 600 Tm ${neighbor} ET`);
    }
  });

  it('uses the CropBox when the active PDF clip extends beyond it', async () => {
    const doc = await pdfLib.PDFDocument.load(await readFixture());
    doc.getPage(1).setCropBox(0, 0, 90, 800);
    const capability = await inspect(await doc.save());
    expect(capability).toMatchObject({ status: 'unavailable', reasons: expect.arrayContaining([
      expect.stringMatching(/(?:page|clip) boundary limits the available space to 30\.00 pt/),
    ]) });
  });

  it.each([1, 32])('keeps the decision with %i content entries', async (streamCount) => {
    const doc = await pdfLib.PDFDocument.load(await readFixture());
    const content = readExistingTextPageContentStreamsFromDocument(doc, 1, pdfLib);
    const program = content.streams.map((entry) => new TextDecoder().decode(entry.decodedBytes)).join('');
    const beforeTarget = program.slice(0, program.indexOf('(TAG.) Tj'));
    const cuts = [0, ...[...beforeTarget.matchAll(/\s+/g)].slice(0, streamCount - 1)
      .map((match) => match.index + match[0].length), program.length];
    expect(cuts).toHaveLength(streamCount + 1);
    const refs = cuts.slice(1).map((end, index) => doc.context.register(doc.context.flateStream(program.slice(cuts[index], end))));
    doc.getPage(1).node.set(pdfLib.PDFName.of('Contents'), streamCount === 1 ? refs[0] : doc.context.obj(refs));
    const capability = await inspect(await doc.save());
    expect(capability).toMatchObject({ status: 'native', nativeFit: { status: 'fits' } });
  });

  it('re-proves clearance during the write when the clip changes but the checked text ranges still match', async () => {
    const bytes = await readFixture();
    const checked = await inspect(bytes);
    if (checked.status !== 'native') throw new Error(`Expected native fit before changing the clip, got ${checked.status}`);
    const doc = await pdfLib.PDFDocument.load(bytes);
    updateClip(doc, '40 560  50 90 re W* n');
    const before = readExistingTextPageContentStreamsFromDocument(doc, 1, pdfLib);
    await expect(applySimpleExistingTextReplacementToDocument(doc, pdfLib, {
      currentRevisionId: revision, span, intent: checked.intent, provenance: checked.provenance,
    })).rejects.toThrow(/text clip boundary limits/);
    const after = readExistingTextPageContentStreamsFromDocument(doc, 1, pdfLib);
    expect(after.streams).toEqual(before.streams);
  });
});
