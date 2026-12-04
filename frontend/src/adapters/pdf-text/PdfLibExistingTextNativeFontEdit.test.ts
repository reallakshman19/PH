// @vitest-environment node
import { readFile } from 'node:fs/promises';
import * as lib from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { createFrameFromSpans } from '@/core/existing-text/frameGeometry';
import { applyResizeTextFrameInBytes } from './PdfLibExistingTextFrameReconstruction';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { validateReplaceExistingTextCommandPayload } from '@/core/existing-text/commandValidation';
import type { ExistingTextSpanStyleOverride } from '@/core/existing-text/types';
import { loadArchivalFontkit } from '@/core/pdfa/lazyFontkit';
import { generateMockPdf } from '@/core/mock/mockPdfGenerator';
import { applySimpleExistingTextReplacementToDocument } from './PdfLibExistingTextReplacement';
import { evaluateExistingTextUiCapability } from './PdfLibExistingTextUiEvaluation';

const revision = 'edit-native-proof';

async function inspect(bytes: Uint8Array) {
  const pdf = await getDocument({ data: Uint8Array.from(bytes) }).promise;
  try {
    const { items } = await (await pdf.getPage(1)).getTextContent();
    return items.flatMap((item, sourceIndex) => {
      if (!('str' in item) || !item.str.trim()) return [];
      const [a, b, c, d, e, f] = item.transform;
      return [buildExistingTextSpan({ revisionId: revision, pageId: 'page-1', pageIndex: 0 }, {
        sourceIndex, text: item.str, width: item.width, height: item.height, transform: [a, b, c, d, e, f],
        fontName: item.fontName, direction: item.dir, hasEol: item.hasEOL,
      })];
    });
  } finally {
    await pdf.destroy();
  }
}

async function check(bytes: Uint8Array, text: string, replacementText: string, styleOverride?: ExistingTextSpanStyleOverride) {
  const before = await inspect(bytes);
  const span = before.find((entry) => entry.text === text);
  if (!span) throw new Error('The fixture is missing the selected text.');
  const result = await evaluateExistingTextUiCapability({
    pdfBytes: bytes, currentRevisionId: revision, span, replacementText, styleOverride,
  });
  return { before, span, result };
}

async function assertNativeEdit(bytes: Uint8Array, text: string, replacement: string, style?: ExistingTextSpanStyleOverride) {
  const { before, span, result } = await check(bytes, text, replacement, style);
  if (result.status !== 'native') throw new Error(JSON.stringify(result));
  expect(result.nativeFit.expansionClearance).toBe('proved');
  const payload = { schemaVersion: 1, span, intent: result.intent, provenance: result.provenance };
  expect(validateReplaceExistingTextCommandPayload(payload, revision)).toEqual([]);
  const document = await lib.PDFDocument.load(bytes);
  await applySimpleExistingTextReplacementToDocument(document, lib, { ...payload, currentRevisionId: revision });
  const after = await inspect(await document.save());
  expect(after.map((entry) => entry.text)).toEqual(before.map((entry) => entry.id === span.id ? replacement : entry.text));
  const changed = after.find((entry) => entry.text === replacement);
  expect(changed?.fontSizePt).toBeCloseTo(span.fontSizePt, 4);
  expect(changed?.originPt).toEqual(span.originPt);
  for (const [index, original] of before.entries()) {
    if (original.id !== span.id) expect(after[index].originPt).toEqual(original.originPt);
  }
  return result.nativeFit;
}

describe('native PDF text edits on decorated pages', () => {
  it('edits the exact cover labels, keeping the background and fitting before the leader dots', async () => {
    const bytes = await generateMockPdf();
    const badge = await assertNativeEdit(bytes, 'DEV ONLY', 'DEV ONLYSS');
    expect(badge.letterSpacingReductionPt).toBeUndefined();
    const title = await assertNativeEdit(bytes, 'Cover & Table of Contents', 'Cover & Table of ContentsSS');
    expect(title.letterSpacingReductionPt).toBeGreaterThan(0);
  });

  it('checks a longer replacement in the original translated and scaled text object', async () => {
    const document = await lib.PDFDocument.create();
    const page = document.addPage();
    const font = await document.embedFont(lib.StandardFonts.HelveticaBold);
    page.drawRectangle({ x: 30, y: 600, width: 340, height: 60, color: lib.rgb(0.2, 0.3, 0.4) });
    page.pushOperators(lib.pushGraphicsState(), lib.concatTransformationMatrix(1.25, 0, 0, 1.25, 44, 620));
    page.drawText('KRISHNA MOORTHY', { x: 0, y: 0, size: 13, font, color: lib.rgb(1, 1, 1) });
    page.pushOperators(lib.popGraphicsState());
    page.drawText('Separate row', { x: 44, y: 560, size: 13, font });
    const bytes = await document.save();
    await assertNativeEdit(bytes, 'KRISHNA MOORTHY', 'KRISHNA MOORTHYSS');
    const withFont = await assertNativeEdit(bytes, 'KRISHNA MOORTHY', 'KRISHNA MOORTHYSS', { fontFamily: 'Times-Roman' });
    expect(withFont.baseFont).toBe('Times-Bold');
  });

  it('uses a checked replacement font when the original subset lacks S', async () => {
    const document = await lib.PDFDocument.create();
    document.registerFontkit(await loadArchivalFontkit());
    const fontBytes = await readFile(new URL('../../core/pdf-fonts/assets/ibm-plex/IBMPlexSans-Regular.ttf', import.meta.url));
    const font = await document.embedFont(fontBytes, { subset: true });
    const page = document.addPage();
    page.drawLine({ start: { x: 50, y: 650 }, end: { x: 310, y: 650 } });
    page.drawText('FEED-QM-FOM-023, Rev.09', { x: 60, y: 675, size: 14, font });
    page.drawText('Unrelated row', { x: 60, y: 620, size: 12, font });
    const bytes = await document.save();
    const text = 'FEED-QM-FOM-023, Rev.09';
    const replacement = text + 'SS';
    const original = await check(bytes, text, replacement);
    expect(original.result).toMatchObject({ status: 'native', nativeFit: { layoutAdvisory: expect.any(String) } });
    if (original.result.status !== 'native') throw new Error('Expected automatic font recovery');
    const edited = await lib.PDFDocument.load(bytes);
    await applySimpleExistingTextReplacementToDocument(edited, lib, {
      currentRevisionId: revision, span: original.span, intent: original.result.intent, provenance: original.result.provenance,
    });
    expect((await inspect(await edited.save())).map(s => s.text).join('')).toContain(replacement);
    const footer = await check(bytes, text, text + '111');
    if (footer.result.status !== 'native') throw new Error(JSON.stringify(footer.result));
    const footerDocument = await lib.PDFDocument.load(bytes);
    await applySimpleExistingTextReplacementToDocument(footerDocument, lib, {
      currentRevisionId: revision, span: footer.span, intent: footer.result.intent, provenance: footer.result.provenance,
    });
    const savedFooter = (await inspect(await footerDocument.save())).map(row => row.text).join('');
    expect(savedFooter).toContain('FEED-QM-FOM-023, Rev.09111');
    const accented = await check(bytes, text, text + ' é');
    if (accented.result.status !== 'native') throw new Error(JSON.stringify(accented.result));
    expect(validateReplaceExistingTextCommandPayload({
      schemaVersion: 1, span: accented.span, intent: accented.result.intent, provenance: accented.result.provenance,
    }, revision)).toEqual([]);
    const accentedDocument = await lib.PDFDocument.load(bytes);
    await applySimpleExistingTextReplacementToDocument(accentedDocument, lib, {
      currentRevisionId: revision, span: accented.span, intent: accented.result.intent, provenance: accented.result.provenance,
    });
    const accentRows = await inspect(await accentedDocument.save());
    expect(accentRows.map(row => row.text).join('')).toContain(text + 'é');
    expect(accentRows.find(row => row.text === 'é')!.originPt.x).toBeGreaterThan(
      accented.span.originPt.x + accented.span.advanceWidthPt + 1,
    );
    const interior = text.replace('Rev.09', 'Rev.019');
    const middle = await check(bytes, text, interior);
    if (middle.result.status !== 'native') throw new Error(JSON.stringify(middle.result));
    const middleDocument = await lib.PDFDocument.load(bytes);
    await applySimpleExistingTextReplacementToDocument(middleDocument, lib, {
      currentRevisionId: revision, span: middle.span, intent: middle.result.intent, provenance: middle.result.provenance,
    });
    expect((await inspect(await middleDocument.save())).map(s => s.text).join('')).toContain(interior);
    const fit = await assertNativeEdit(bytes, text, replacement, { fontFamily: 'Helvetica' });
    expect(fit.baseFont).toBe('Helvetica');
  });

  it('keeps an expanded edit available with an advisory when a nearby drawing limits room', async () => {
    const document = await lib.PDFDocument.create();
    const page = document.addPage();
    const font = await document.embedFont(lib.StandardFonts.Helvetica);
    page.drawText('Label', { x: 60, y: 700, size: 12, font });
    const edge = 60 + font.widthOfTextAtSize('Label', 12) + 4;
    page.drawLine({ start: { x: edge, y: 690 }, end: { x: edge, y: 721 } });
    const { result } = await check(await document.save(), 'Label', 'Label followed by a much longer phrase');
    expect(result).toMatchObject({ status: 'native', nativeFit: { layoutAdvisory: expect.any(String) } });
  });
});

describe('source-backed text frame resize', () => {
  it('reflows a real PDF selection without duplicating it or moving the neighboring text', async () => {
    const document = await lib.PDFDocument.create();
    const page = document.addPage([400, 400]);
    const font = await document.embedFont(lib.StandardFonts.Helvetica);
    const source = 'Select only this row';
    page.drawRectangle({ x: 40, y: 270, width: 320, height: 90, color: lib.rgb(0.4, 0.5, 0.6) });
    page.drawText(source, { x: 60, y: 330, font, size: 12 });
    page.drawText('Neighbor row', { x: 190, y: 330, font, size: 12 });
    const original = await document.save();
    const sourceDocument = await lib.PDFDocument.load(original);
    sourceDocument.getPage(0).node.addContentStream(sourceDocument.context.register(
      sourceDocument.context.flateStream('% trailing comment without a newline'),
    ));
    const bytes = await sourceDocument.save();
    const before = await inspect(bytes);
    const span = before.find(row => row.text === source);
    if (!span) throw new Error('Missing source fixture row');
    const frame = createFrameFromSpans([span], 0, span.pageId, revision);
    if (!frame) throw new Error('Could not build the selected text frame');

    const { modifiedBytes, result } = await applyResizeTextFrameInBytes({
      pdfBytes: bytes, currentRevisionId: revision, pageIndex: 0,
      intent: {
        schemaVersion: 1, sourceRevisionId: revision, pageIndex: 0, pageId: span.pageId,
        frame, newWidthPt: 55, handle: 'e',
      },
    });

    expect(result.lines.length).toBeGreaterThan(1);
    expect(result.lines.join(' ')).toBe(source);
    const after = await inspect(modifiedBytes);
    expect(after.filter(row => row.text !== 'Neighbor row').map(row => row.text).join(' ')).toBe(source);
    expect(after.find(row => row.text === 'Neighbor row')?.originPt)
      .toEqual(before.find(row => row.text === 'Neighbor row')?.originPt);
  });

  it.each([
    ['rotated', [0.8, 0.6, -0.6, 0.8, 120, 250]],
    ['unequal and sheared', [1.2, 0.3, 0.4, 0.8, 120, 250]],
  ] as const)('reflows %s text along its actual axes and keeps neighboring text fixed', async (_label, matrix) => {
    const doc = await lib.PDFDocument.create();
    const page = doc.addPage([450, 450]);
    const font = await doc.embedFont(lib.StandardFonts.Helvetica);
    page.setCropBox(21, 29, 390, 380);
    const sourceText = 'Select only this row';
    page.pushOperators(lib.pushGraphicsState(), lib.concatTransformationMatrix(matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5]));
    page.drawText(sourceText, { x: 0, y: 0, size: 12, font });
    page.pushOperators(lib.popGraphicsState());
    page.drawText('Neighbour stays', { x: 60, y: 180, size: 12, font });
    const pdfBytes = await doc.save();
    const before = await inspect(pdfBytes);
    const span = before.find(item => item.text === sourceText)!;
    const frame = createFrameFromSpans([span], 0, span.pageId, revision)!;
    const { modifiedBytes, result } = await applyResizeTextFrameInBytes({
      pdfBytes, currentRevisionId: revision, pageIndex: 0,
      intent: { schemaVersion: 1, sourceRevisionId: revision, pageIndex: 0, pageId: span.pageId,
        frame, newWidthPt: 52, handle: 'e' },
    });
    expect(result.lines.length).toBeGreaterThan(1);
    const saved = await inspect(modifiedBytes);
    const wrapped = saved.filter(item => item.text !== 'Neighbour stays');
    expect(wrapped.map(item => item.text).join(' ')).toBe(sourceText);
    for (const [lineIndex, line] of wrapped.entries()) {
      span.transform.slice(0, 4).forEach((value, i) => expect(line.transform[i]).toBeCloseTo(value, 5));
      const up = Math.hypot(span.transform[2], span.transform[3]);
      expect(line.transform[4]).toBeCloseTo(span.transform[4] - lineIndex * frame.leadingPt * span.transform[2] / up, 5);
      expect(line.transform[5]).toBeCloseTo(span.transform[5] - lineIndex * frame.leadingPt * span.transform[3] / up, 5);
    }
    expect(saved.find(item => item.text === 'Neighbour stays')?.transform)
      .toEqual(before.find(item => item.text === 'Neighbour stays')?.transform);
    expect((await lib.PDFDocument.load(modifiedBytes)).getPage(0).getCropBox()).toEqual({ x: 21, y: 29, width: 390, height: 380 });
  });

  it('does not commit a resize that would hide wrapped text below a cropped page', async () => {
    const doc = await lib.PDFDocument.create();
    const page = doc.addPage([350, 350]);
    page.setCropBox(20, 85, 300, 230);
    page.drawText('Multiple words along the visible lower edge', { x: 45, y: 92, size: 12 });
    const pdfBytes = await doc.save();
    const [span] = await inspect(pdfBytes);
    const frame = createFrameFromSpans([span], 0, span.pageId, revision)!;
    await expect(applyResizeTextFrameInBytes({ pdfBytes, currentRevisionId: revision, pageIndex: 0,
      intent: { schemaVersion: 1, sourceRevisionId: revision, pageIndex: 0, pageId: span.pageId,
        frame, newWidthPt: 50, handle: 'e' },
    })).rejects.toThrow('outside the visible PDF page');
    expect((await inspect(pdfBytes))[0].text).toBe(span.text);
  });
});

describe('source-object rewrite for affine text', () => {
  it.each([
    ['rotated', [0.8, 0.6, -0.6, 0.8, 60, 300]],
    ['sheared', [1.25, 0, 0.35, 0.8, 60, 300]],
  ] as const)('preserves the full %s transform and the neighboring row', async (_label, matrix) => {
    const doc = await lib.PDFDocument.create();
    const page = doc.addPage([450, 450]);
    const font = await doc.embedFont(lib.StandardFonts.Helvetica);
    const [a, b, c, d, x, y] = matrix;
    page.pushOperators(lib.pushGraphicsState(), lib.concatTransformationMatrix(a, b, c, d, x, y));
    page.drawText('Initial heading', { x: 0, y: 0, size: 12, font });
    page.pushOperators(lib.popGraphicsState());
    page.drawText('Untouched second row', { x: 60, y: 235, size: 12, font });
    const bytes = await doc.save();
    const { span, before, result } = await check(bytes, 'Initial heading', 'Updated headline');
    if (result.status !== 'native') throw new Error(JSON.stringify(result));
    expect(result.intent.nativeFontEdit).toBe(true);
    expect(validateReplaceExistingTextCommandPayload({ schemaVersion: 1, span,
      intent: result.intent, provenance: result.provenance }, revision)).toEqual([]);
    const edited = await lib.PDFDocument.load(bytes);
    await applySimpleExistingTextReplacementToDocument(edited, lib, {
      currentRevisionId: revision, span, intent: result.intent, provenance: result.provenance,
    });
    const after = await inspect(await edited.save());
    const line = after.find(item => item.text === 'Updated headline');
    expect(line?.transform).toEqual(span.transform);
    expect(after.map(item => item.text)).not.toContain('Initial heading');
    expect(after.find(item => item.text === 'Untouched second row')?.transform)
      .toEqual(before.find(item => item.text === 'Untouched second row')?.transform);
  });
});
