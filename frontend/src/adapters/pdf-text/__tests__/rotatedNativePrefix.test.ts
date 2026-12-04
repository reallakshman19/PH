// @vitest-environment node
import { readFile } from 'node:fs/promises';
import * as lib from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { validateReconstructExistingTextCommandPayload, validateReplaceExistingTextCommandPayload } from '@/core/existing-text/commandValidation';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { readExistingTextPageContentStreamsFromDocument } from '../PdfLibExistingTextContentStreams';
import { applySimpleExistingTextReplacementToDocument } from '../PdfLibExistingTextReplacement';
import { evaluateExistingTextUiCapability } from '../PdfLibExistingTextUiEvaluation';

const fixture = new URL('../../../../../validation/existing-text/fixtures/clear-input.pdf', import.meta.url);
const basis = { revisionId: 'rotated-prefix', pageId: 'page-2', pageIndex: 1 };

async function makeDrawing(matrix = '0 1 -1 0', tail = 'ET', operand = '(TAG.) Tj', renderMode = '', marked = false) {
  const doc = await lib.PDFDocument.load(await readFile(fixture));
  const page = doc.getPage(1);
  const source = [
    'q 40 480 330 240 re W* n',
    '0.5 w 76 540 m 76 650 l S',
    'BT /F2+0 11 Tf 1 0 0 1 85 650 Tm (KEEP ROW ABOVE) Tj ET',
    ...(marked ? ['/Span << /ActualText (TAG.) >> BDC'] : []),
    `BT /F2+0 11 Tf ${matrix} 100 560 Tm ${renderMode} ${operand} ${tail}`,
    ...(marked ? ['EMC'] : []),
    'BT /F2+0 11 Tf 1 0 0 1 85 530 Tm (KEEP ROW BELOW) Tj ET Q',
  ].join('\n');
  page.node.set(lib.PDFName.of('Contents'), doc.context.register(doc.context.flateStream(source)));
  const pdfBytes = await doc.save();
  const items = await extract(pdfBytes);
  const row = items.find(item => item.text === 'TAG.');
  if (!row) throw new Error('The rotated label was not independently extracted.');
  return { doc, source, pdfBytes, row, items };
}

async function extract(bytes: Uint8Array) {
  const document = await getDocument({ data: bytes.slice(), disableFontFace: true }).promise;
  try {
    const items = (await (await document.getPage(2)).getTextContent()).items;
    return items.flatMap((item, sourceIndex) => 'str' in item ? [
      buildExistingTextSpan(basis, {
        sourceIndex, text: item.str,
        transform: [item.transform[0], item.transform[1], item.transform[2], item.transform[3], item.transform[4], item.transform[5]],
        width: item.width, height: item.height,
        direction: item.dir, fontName: item.fontName, hasEol: item.hasEOL,
      }),
    ] : []);
  } finally {
    await document.destroy();
  }
}

async function check(drawing: Awaited<ReturnType<typeof makeDrawing>>, replacementText: string) {
  return evaluateExistingTextUiCapability({
    pdfBytes: drawing.pdfBytes, currentRevisionId: basis.revisionId, span: drawing.row, replacementText,
  });
}

describe('exact edit of a cardinal-rotated PDF label', () => {
  it.each(['0 1 -1 0', '0 -1 1 0', '-1 0 0 -1'])('retains the original prefix in place (%s)', async (matrix) => {
    const drawing = await makeDrawing(matrix);
    const capability = await check(drawing, 'TAG');
    if (capability.status !== 'native') throw new Error(`Expected native edit, got ${capability.status}`);
    const payload = { schemaVersion: 1, span: drawing.row, intent: capability.intent, provenance: capability.provenance };
    expect(validateReplaceExistingTextCommandPayload(payload, basis.revisionId)).toEqual([]);
    expect(validateReconstructExistingTextCommandPayload(payload, basis.revisionId)).not.toEqual([]);
    await applySimpleExistingTextReplacementToDocument(drawing.doc, lib, {
      ...payload, currentRevisionId: basis.revisionId,
    });
    const out = readExistingTextPageContentStreamsFromDocument(drawing.doc, 1, lib);
    expect(new TextDecoder().decode(out.streams[0].decodedBytes)).toBe(drawing.source.replace('(TAG.) Tj', '<544147> Tj'));
    const reopened = await extract(await drawing.doc.save());
    const target = reopened.find(item => item.text === 'TAG');
    expect(target?.transform).toEqual(drawing.row.transform);
    for (const neighbor of drawing.items.filter(item => item.text.startsWith('KEEP'))) {
      expect(reopened.find(item => item.text === neighbor.text)?.transform).toEqual(neighbor.transform);
    }
  });

  it('rechecks a changed draft at the write boundary before touching the stream', async () => {
    const d = await makeDrawing();
    const checked = await check(d, 'TAG');
    if (checked.status !== 'native') throw new Error('The original prefix was not proved.');
    const forged = { ...checked.intent, replacementText: 'TAX.' };
    const payload = { schemaVersion: 1, span: d.row, intent: forged, provenance: checked.provenance };
    expect(validateReplaceExistingTextCommandPayload(payload, basis.revisionId)).not.toEqual([]);
    await expect(applySimpleExistingTextReplacementToDocument(d.doc, lib, {
      ...payload, currentRevisionId: basis.revisionId,
    })).rejects.toThrow(/does not qualify/);
    expect(new TextDecoder().decode(readExistingTextPageContentStreamsFromDocument(d.doc, 1, lib)
      .streams[0].decodedBytes)).toBe(d.source);
  });

  it.each(['TAGS.', 'AG.', 'TAX.'])('supports a non-prefix edit at the original rotated baseline (%s)', async replacementText => {
    const d = await makeDrawing();
    const capability = await check(d, replacementText);
    if (capability.status !== 'native') throw new Error(JSON.stringify(capability));
    expect(capability.intent.nativeFontEdit).toBe(true);
    await applySimpleExistingTextReplacementToDocument(d.doc, lib, {
      span: d.row, intent: capability.intent, provenance: capability.provenance, currentRevisionId: basis.revisionId,
    });
    const reopened = await extract(await d.doc.save());
    const changed = reopened.filter(item => item.text && !item.text.startsWith('KEEP'));
    expect(changed.map(item => item.text).join('')).toBe(replacementText);
    expect(changed[0].transform).toEqual(d.row.transform);
    expect(reopened.filter(item => item.text.startsWith('KEEP')).map(item => item.transform))
      .toEqual(d.items.filter(item => item.text.startsWith('KEEP')).map(item => item.transform));
  });

  it('does not claim native style or deletion support through an affine font substitution', async () => {
    const d = await makeDrawing();
    expect((await check(d, '')).status).not.toBe('native');
    expect((await evaluateExistingTextUiCapability({
      pdfBytes: d.pdfBytes, currentRevisionId: basis.revisionId, span: d.row,
      replacementText: 'TAG', styleOverride: { fontSizePt: 16 },
    })).status).not.toBe('native');
  });

  it('does not orphan the original accessibility text in a marked-content span', async () => {
    const d = await makeDrawing(undefined, undefined, undefined, undefined, true);
    expect((await check(d, 'TAG')).status).not.toBe('native');
  });

  it.each([
    ['0 1 -1 0', '[-3000 (KEEP)] TJ ET', '(TAG.) Tj'],
    ['0 1 -1 0', 'ET', '[(TAG.)] TJ'],
  ])('does not apply the retained-prefix optimization to a different source show (%s; %s; %s)', async (matrix, tail, operand) => {
    expect((await check(await makeDrawing(matrix, tail, operand), 'TAG')).status).not.toBe('native');
  });
});
