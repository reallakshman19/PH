import { PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { createFrameFromSpans } from '@/core/existing-text/frameGeometry';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { resolveIndependentTextShow } from '@/core/existing-text/independentTextShow';
import { applyMoveTextFrameInBytes } from '../PdfLibExistingTextFrameReconstruction';
import { readExistingTextPageContentStreams } from '../PdfLibExistingTextContentStreams';
import { replaceSimpleExistingTextTj } from '../PdfLibExistingTextReplacement';
import { evaluateExistingTextUiCapability } from '../PdfLibExistingTextUiEvaluation';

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

async function clippedDrawing(streams = sourceStreams) {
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
    Widths: Array.from({ length: 95 }, () => 600),
    ToUnicode: cmap,
  }));
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: font } }));
  page.node.set(PDFName.of('Contents'), doc.context.obj(streams.map((text) =>
    doc.context.register(doc.context.flateStream(text)),
  )));
  return doc.save();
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

  it('refuses a drag when the next show depends on the selected placement', async () => {
    const pdfBytes = await clippedDrawing([
      sourceStreams[0],
      sourceStreams[1].replace(`(${selected}) Tj\n0 -14 Td`, `(${selected}) Tj`),
      sourceStreams[2],
    ]);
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

  it('keeps visual fallback blocked when a long replacement exceeds the clipped line', async () => {
    const pdfBytes = await clippedDrawing();
    const result = await evaluateExistingTextUiCapability({
      pdfBytes, currentRevisionId: revisionId, span: spanFor(4), replacementText: selected.repeat(2),
    });
    expect(result).toMatchObject({ status: 'unavailable', reasons: expect.arrayContaining(['CLIPPING_UNSUPPORTED']) });
  });
});
