import * as pdfLib from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { createFrameFromSpans } from '@/core/existing-text/frameGeometry';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { listNativeTextRowItems } from '@/core/existing-text/nativeTextRows';
import { resolveIndependentTextRow } from '@/core/existing-text/independentTextShow';
import { listNativeTextSourceItems } from '@/core/existing-text/nativeTextSourceCatalog';
import { validateReplaceExistingTextCommandPayload } from '@/core/existing-text/commandValidation';
import { findParagraphForSpan } from '@/core/existing-text/paragraphClusterer';
import { resolveIndependentTextShow } from '@/core/existing-text/independentTextShow';
import { applyMoveTextFrameInBytes } from '../PdfLibExistingTextFrameReconstruction';
import {
  readExistingTextPageContentStreams,
  readExistingTextPageContentStreamsFromDocument,
} from '../PdfLibExistingTextContentStreams';
import { applyExistingTextParagraphReplacementToDocument } from '../PdfLibExistingTextParagraphReconstruction';
import { replaceSimpleExistingTextTj } from '../PdfLibExistingTextReplacement';
import { evaluateExistingTextUiCapability } from '../PdfLibExistingTextUiEvaluation';

const { PDFDocument, PDFName } = pdfLib;
const revisionId = 'source-revision';
const pageId = 'drawing-1';
const selected = 'MAINTENANCE ACCESS FOR THE RETURN FILTER.';
const rows = ['CHECK DRAWING SCALE.', 'CONFIRM FAN TAG.', 'VERIFY CLEARANCE.', 'CHECK MOUNTING.', selected, 'RECORD FINAL DIMENSIONS.'];
const pointSize = 11;
const width = pointSize * 0.6;
const sourceStreams = [
  'q\n0 0 600 800 re W* n\n10 10 500 750 re S\n',
  `BT /F1 11 Tf 1 0 0 1 60 600 Tm\n${rows.map((text) => `(${text}) Tj`).join('\n0 -14 Td\n')}\nET\n`,
  '0 680 m 600 680 l S\nQ\n',
];
const chainedStreams = [
  sourceStreams[0],
  sourceStreams[1].replace(`(${selected}) Tj\n0 -14 Td`, `(${selected}) Tj`),
  sourceStreams[2],
];

function spanFor(index: number, text = rows[index], dx = 0, dy = 0) {
  return buildExistingTextSpan({ revisionId, pageId, pageIndex: 0 }, {
    sourceIndex: index,
    text,
    transform: [pointSize, 0, 0, pointSize, 60 + dx, 600 - index * 14 + dy],
    width: text.length * width,
    height: pointSize,
    direction: 'ltr',
    fontName: 'g_d0_f1',
    hasEol: true,
  });
}

async function clippedDrawing(streams = sourceStreams, knownWidths = true) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 800]);
  const cmap = doc.context.register(doc.context.flateStream(
    '1 begincodespacerange\n<20> <7E>\nendcodespacerange\n1 beginbfrange\n<20> <7E> <0020>\nendbfrange',
  ));
  const font = doc.context.register(doc.context.obj({
    Type: 'Font',
    Subtype: 'TrueType',
    BaseFont: 'ABCDEF+DrawingFont',
    Encoding: 'WinAnsiEncoding',
    FirstChar: 32,
    LastChar: 126,
    ...(knownWidths ? { Widths: Array.from({ length: 95 }, () => 600) } : {}),
    ToUnicode: cmap,
  }));
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: font } }));
  page.node.set(PDFName.of('Contents'), doc.context.obj(streams.map((text) =>
    doc.context.register(doc.context.flateStream(text)),
  )));
  return doc.save();
}

function paragraphInput(editedRows: readonly string[]) {
  const paragraph = findParagraphForSpan(spanFor(4), rows.map((_, index) => spanFor(index)));
  return {
    currentRevisionId: revisionId,
    paragraph,
    intent: {
      schemaVersion: 1 as const,
      paragraphId: paragraph.paragraphId,
      pageIndex: paragraph.pageIndex,
      originalText: paragraph.fullText,
      replacementText: editedRows.join('\n'),
      layoutMode: 'preserve-source-lines' as const,
    },
  };
}

function moveInput(pdfBytes: Uint8Array, span = spanFor(4)) {
  const frame = createFrameFromSpans([span], 0, pageId, revisionId)!;
  return {
    pdfBytes,
    currentRevisionId: revisionId,
    pageIndex: 0,
    intent: {
      schemaVersion: 1 as const,
      sourceRevisionId: revisionId,
      pageIndex: 0,
      pageId,
      frame,
      sourceSpan: span,
      targetPosition: { x: frame.bounds.x + 55, y: frame.bounds.y + 21 },
    },
  };
}

describe('selected existing text on a clipped drawing', () => {
  it('moves only row 6 and keeps adjacent relative positions, graphics and clipping byte-identical', async () => {
    const pdfBytes = await clippedDrawing();
    const result = await applyMoveTextFrameInBytes(moveInput(pdfBytes));
    const decoded = await readExistingTextPageContentStreams(result.modifiedBytes, 0);
    const streams = decoded.streams.map((stream) => new TextDecoder().decode(stream.decodedBytes));
    expect(streams).toEqual([
      sourceStreams[0],
      sourceStreams[1].replace(`(${selected}) Tj`, `\n1 0 0 1 115 565 Tm\n(${selected}) Tj\n1 0 0 1 60 544 Tm\n`),
      sourceStreams[2],
    ]);
    expect(resolveIndependentTextShow(decoded, spanFor(5))).toHaveProperty('show');
    expect(resolveIndependentTextShow(decoded, spanFor(3))).toHaveProperty('show');
    expect(resolveIndependentTextShow(decoded, spanFor(4))).toHaveProperty('reason');
    expect(resolveIndependentTextShow(decoded, spanFor(4, selected, 55, 21))).toHaveProperty('show');
  });

  it('preserves the original cursor of a text show on the same baseline when moving the selected show', async () => {
    const pdfBytes = await clippedDrawing(chainedStreams);
    const following = spanFor(5, rows[5], selected.length * width, 14);
    const original = await readExistingTextPageContentStreams(pdfBytes, 0);
    expect(resolveIndependentTextShow(original, following)).toHaveProperty('show');

    const result = await applyMoveTextFrameInBytes(moveInput(pdfBytes));
    const updated = await readExistingTextPageContentStreams(result.modifiedBytes, 0);
    expect(resolveIndependentTextShow(updated, spanFor(4, selected, 55, 21))).toHaveProperty('show');
    expect(resolveIndependentTextShow(updated, following)).toHaveProperty('show');
  });

  it('refuses a move when the following cursor has unknown glyph advances', async () => {
    const pdfBytes = await clippedDrawing(chainedStreams, false);
    await expect(applyMoveTextFrameInBytes(moveInput(pdfBytes))).rejects.toThrow(/shares its position/);
  });

  it('inserts the added TrueType glyph with restored spacing and keeps every other operation', async () => {
    const pdfBytes = await clippedDrawing();
    const span = spanFor(4);
    const replacementText = selected.replace('FILTER.', 'FILTERS.');
    const capability = await evaluateExistingTextUiCapability({ pdfBytes, currentRevisionId: revisionId, span, replacementText });
    expect(capability).toMatchObject({ status: 'native', nativeFit: { letterSpacingReductionPt: expect.any(Number) } });
    if (capability.status !== 'native') throw new Error('Expected native capability.');
    const result = await replaceSimpleExistingTextTj({
      pdfBytes, currentRevisionId: revisionId, span, intent: capability.intent, provenance: capability.provenance,
    });
    const decoded = await readExistingTextPageContentStreams(result.pdfBytes, 0);
    const streams = decoded.streams.map((stream) => new TextDecoder().decode(stream.decodedBytes));
    expect(streams[0]).toBe(sourceStreams[0]);
    expect(streams[2]).toBe(sourceStreams[2]);
    expect(streams[1].replace(/\n-\d+\.\d+ Tc\n<[^>]+> Tj\n0 Tc\n/u, `(${selected}) Tj`)).toBe(sourceStreams[1]);
    expect(result.proof).toMatchObject({ prefixBytesPreserved: true, suffixBytesPreserved: true });
    expect(resolveIndependentTextShow(decoded, spanFor(4, replacementText))).toHaveProperty('show');
    expect(resolveIndependentTextShow(decoded, spanFor(5))).toHaveProperty('show');
  });

  it('rebuilds a selected multi-show row while preserving unrelated text and graphics', async () => {
    const bytes = await clippedDrawing([sourceStreams[0],
      'BT /F1 11 Tf 1 0 0 1 60 600 Tm\n(AB) Tj\n(CD) Tj\n0 -14 Td\n(NEXT) Tj\nET\n', sourceStreams[2]]);
    const span = spanFor(0, 'ABCD');
    const replacementText = 'XBCYDE';
    const result = await evaluateExistingTextUiCapability({ pdfBytes: bytes, currentRevisionId: revisionId, span, replacementText });
    if (result.status !== 'native') throw new Error(JSON.stringify(result));
    expect(result.intent.rowRewrite).toEqual({ start: 0, end: 2 });
    const updated = await replaceSimpleExistingTextTj({ pdfBytes: bytes, currentRevisionId: revisionId, span,
      intent: result.intent, provenance: result.provenance });
    const decoded = await readExistingTextPageContentStreams(updated.pdfBytes, 0);
    const streams = decoded.streams.map(s => new TextDecoder().decode(s.decodedBytes));
    expect(streams[0]).toBe(sourceStreams[0]);
    expect(streams[2]).toBe(sourceStreams[2]);
    expect(streams[1]).not.toContain('(CD) Tj');
    expect(resolveIndependentTextShow(decoded, spanFor(1, 'NEXT'))).toHaveProperty('show');
  });

  it('does not claim a clipped native replacement is visible', async () => {
    const pdfBytes = await clippedDrawing();
    const result = await evaluateExistingTextUiCapability({
      pdfBytes, currentRevisionId: revisionId, span: spanFor(4), replacementText: selected.repeat(2),
    });
    expect(result).toMatchObject({ status: 'unavailable', nativeFit: { status: 'overflows' } });
  });

  it('rewrites only edited paragraph lines at their original positions in a clipped stream', async () => {
    const document = await PDFDocument.load(await clippedDrawing());
    const replacement = selected.replace('FILTER.', 'FILTERS.');
    const input = paragraphInput(rows.map((text, index) => index === 1 ? '' : index === 4 ? replacement : text));
    const result = await applyExistingTextParagraphReplacementToDocument(document, pdfLib, input);
    expect(result).toMatchObject({ mutationStrategy: 'in-place-lines', originalLineCount: 6, reflowedLineCount: 5 });

    const updated = await readExistingTextPageContentStreams(await document.save(), 0);
    const streams = updated.streams.map((stream) => new TextDecoder().decode(stream.decodedBytes));
    expect([
      streams[0],
      streams[1].replace(/\n-\d+\.\d+ Tc\n<[^>]+> Tj\n0 Tc\n/u, `(${selected}) Tj`),
      streams[2],
    ]).toEqual([
      sourceStreams[0],
      sourceStreams[1].replace(`(${rows[1]}) Tj`, '<> Tj'),
      sourceStreams[2],
    ]);
    expect(resolveIndependentTextShow(updated, spanFor(4, replacement))).toHaveProperty('show');
    expect(resolveIndependentTextShow(updated, spanFor(5))).toHaveProperty('show');
  });

  it('reflows the selected paragraph when a later line cannot fit its original slot', async () => {
    const document = await PDFDocument.load(await clippedDrawing());
    const input = paragraphInput(rows.map((text, index) => index === 1 ? 'CHECK FAN TAG.' : index === 4 ? selected.repeat(2) : text));
    const result = await applyExistingTextParagraphReplacementToDocument(document, pdfLib, input);
    expect(result.mutationStrategy).toBe('reconstructed-block');
    const updated = readExistingTextPageContentStreamsFromDocument(document, 0, pdfLib);
    const streams = updated.streams.map(stream => new TextDecoder().decode(stream.decodedBytes));
    expect(streams).toContain(sourceStreams[0]);
    expect(streams).toContain(sourceStreams[2]);
    expect(streams.join('\n')).not.toContain(`(${selected}) Tj`);
    expect(streams.join('\n')).not.toContain('1 1 1 rg');
  });
});

describe('source-owned selection uses the native mutation commands', () => {
  async function selection(pdfBytes: Uint8Array) {
    const content = await readExistingTextPageContentStreams(pdfBytes, 0);
    const context = { revisionId, pageId, pageIndex: 0 };
    const items = listNativeTextSourceItems(content, context);
    expect(items.map(item => item.text)).toEqual(rows);
    return buildExistingTextSpan(context, items[4]);
  }

  it('moves exactly the chosen source operator with the existing Move transaction', async () => {
    const pdfBytes = await clippedDrawing();
    const span = await selection(pdfBytes);
    expect(span.nativeSource).toBeDefined();
    const result = await applyMoveTextFrameInBytes(moveInput(pdfBytes, span));
    const decoded = await readExistingTextPageContentStreams(result.modifiedBytes, 0);
    expect(decoded.streams.map(stream => new TextDecoder().decode(stream.decodedBytes))).toEqual([
      sourceStreams[0],
      sourceStreams[1].replace(`(${selected}) Tj`, `\n1 0 0 1 115 565 Tm\n(${selected}) Tj\n1 0 0 1 60 544 Tm\n`),
      sourceStreams[2],
    ]);
    expect(resolveIndependentTextShow(decoded, spanFor(5))).toHaveProperty('show');
    expect(resolveIndependentTextShow(decoded, spanFor(4, selected, 55, 21))).toHaveProperty('show');
  });

  it('passes command validation and changes the selected native run without rewriting surrounding content', async () => {
    const pdfBytes = await clippedDrawing();
    const span = await selection(pdfBytes);
    const replacementText = selected.replace('FILTER.', 'FILTERS.');
    const capability = await evaluateExistingTextUiCapability({ pdfBytes, currentRevisionId: revisionId, span, replacementText });
    if (capability.status !== 'native') throw new Error(JSON.stringify(capability));
    const payload = { schemaVersion: 1, span, intent: capability.intent, provenance: capability.provenance };
    expect(validateReplaceExistingTextCommandPayload(payload, revisionId)).toEqual([]);
    const result = await replaceSimpleExistingTextTj({ pdfBytes, currentRevisionId: revisionId, ...payload });
    const decoded = await readExistingTextPageContentStreams(result.pdfBytes, 0);
    expect(Array.from(decoded.streams[0].decodedBytes)).toEqual(Array.from(new TextEncoder().encode(sourceStreams[0])));
    expect(Array.from(decoded.streams[2].decodedBytes)).toEqual(Array.from(new TextEncoder().encode(sourceStreams[2])));
    expect(resolveIndependentTextShow(decoded, spanFor(4, replacementText))).toHaveProperty('show');
    expect(resolveIndependentTextShow(decoded, spanFor(5))).toHaveProperty('show');
  });

  it('rejects a corrupted physical locator at the command boundary instead of matching display text', async () => {
    const pdfBytes = await clippedDrawing();
    const span = await selection(pdfBytes);
    const capability = await evaluateExistingTextUiCapability({
      pdfBytes, currentRevisionId: revisionId, span, replacementText: selected.slice(0, -1),
    });
    if (capability.status !== 'native') throw new Error(JSON.stringify(capability));
    const corrupted = { ...span, nativeSource: { ...span.nativeSource!, operatorIndex: span.nativeSource!.operatorIndex + 1 } };
    expect(validateReplaceExistingTextCommandPayload({
      schemaVersion: 1, span: corrupted, intent: capability.intent, provenance: capability.provenance,
    }, revisionId)).toContain('payload.span native source identity does not match its revision, page and physical operator.');
    await expect(applyMoveTextFrameInBytes(moveInput(pdfBytes, corrupted))).rejects.toThrow(/native source/);
  });
});

describe('explicit multi-operator source rows', () => {
  const mixed = 'BT /F1 12 Tf 1 0 0 1 60 600 Tm (AB) Tj /F1 8 Tf 1 0 0 1 73.8 600 Tm (CD) Tj /F1 12 Tf 1 0 0 1 82.8 600 Tm ( ) Tj 1 0 0 1 200 600 Tm (OTHER) Tj ET\n';
  const context = { revisionId, pageId, pageIndex: 0 };
  async function fixture() {
    const pdfBytes = await clippedDrawing([sourceStreams[0], mixed, sourceStreams[2]]);
    const content = await readExistingTextPageContentStreams(pdfBytes, 0);
    const items = listNativeTextRowItems(content, context);
    const row = buildExistingTextSpan(context, items[0]);
    return { pdfBytes, content, items, row };
  }

  it('retains mixed sizes, kerned advances and physical whitespace in one logical source row', async () => {
    const { content, items, row } = await fixture();
    expect(items.map(item => item.text)).toEqual(['ABCD ', 'OTHER']);
    expect(row.nativeRow?.length).toBe(3);
    expect(row.nativeRow?.map(member => member.range)).toEqual([{ start: 0, end: 2 }, { start: 2, end: 4 }, { start: 4, end: 5 }]);
    const resolved = resolveIndependentTextRow(content, row);
    if ('reason' in resolved) throw new Error(resolved.reason);
    expect(resolved.fragments.map(part => part.show.placement.textSpaceFontSize)).toEqual([12, 8, 12]);
    expect(resolved.fragments.map(part => part.show.provenance.decodedText)).toEqual(['AB', 'CD', ' ']);
  });

  it('moves every member of a mixed-size row and leaves the other text and graphics untouched', async () => {
    const { pdfBytes, row } = await fixture();
    const result = await applyMoveTextFrameInBytes(moveInput(pdfBytes, row));
    const content = await readExistingTextPageContentStreams(result.modifiedBytes, 0);
    const streams = content.streams.map(stream => new TextDecoder().decode(stream.decodedBytes));
    expect(streams[0]).toBe(sourceStreams[0]);
    expect(streams[2]).toBe(sourceStreams[2]);
    const rows = listNativeTextRowItems(content, context);
    expect(rows.map(item => item.text)).toEqual(['ABCD ', 'OTHER']);
    expect(rows[0].transform[4]).toBeCloseTo(115, 5);
    expect(rows[0].transform[5]).toBeCloseTo(621, 5);
    expect(rows[1].transform.slice(4)).toEqual([200, 600]);
    const moved = resolveIndependentTextRow(content, buildExistingTextSpan(context, rows[0]));
    if ('reason' in moved) throw new Error(moved.reason);
    expect(moved.fragments.map(part => part.show.renderMatrix[4])).toEqual([115, 128.8, 137.8]);
  });

  it('does not silently lose or substitute members at mutation time', async () => {
    const { pdfBytes, content, row } = await fixture();
    const members = row.nativeRow!;
    for (const nativeRow of [members.slice(0, 2), [members[0], members[0], members[2]], [members[1], members[0], members[2]]]) {
      const corrupted = { ...row, nativeRow };
      expect(resolveIndependentTextRow(content, corrupted)).toHaveProperty('reason');
      await expect(applyMoveTextFrameInBytes(moveInput(pdfBytes, corrupted))).rejects.toThrow(/physical source members/);
    }
  });

  it('edits one member in place without flattening the other source font sizes', async () => {
    const { pdfBytes, row } = await fixture();
    const replacementText = 'ABCE ';
    const capability = await evaluateExistingTextUiCapability({ pdfBytes, currentRevisionId: revisionId, span: row, replacementText });
    if (capability.status !== 'native') throw new Error(JSON.stringify(capability));
    expect(capability.intent.sourceFragment).toEqual({ start: 2, end: 4 });
    expect(validateReplaceExistingTextCommandPayload({ schemaVersion: 1, span: row, intent: capability.intent,
      provenance: capability.provenance }, revisionId)).toEqual([]);
    const result = await replaceSimpleExistingTextTj({ pdfBytes, currentRevisionId: revisionId, span: row,
      intent: capability.intent, provenance: capability.provenance });
    const after = await readExistingTextPageContentStreams(result.pdfBytes, 0);
    expect(Array.from(after.streams[0].decodedBytes)).toEqual(Array.from(new TextEncoder().encode(sourceStreams[0])));
    expect(Array.from(after.streams[2].decodedBytes)).toEqual(Array.from(new TextEncoder().encode(sourceStreams[2])));
    const runs = listNativeTextSourceItems(after, context, { includeWhitespace: true });
    expect(runs.map(run => run.text)).toEqual(['AB', 'CE', ' ', 'OTHER']);
    expect(runs.map(run => run.transform[3])).toEqual([12, 8, 12, 12]);
  });
});
