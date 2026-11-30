// @vitest-environment node
import { readFile } from 'node:fs/promises';
import * as pdfLib from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { readExistingTextPageContentStreamsFromDocument } from '../PdfLibExistingTextContentStreams';
import { applySimpleExistingTextReplacementToDocument } from '../PdfLibExistingTextReplacement';
import { evaluateExistingTextUiCapability } from '../PdfLibExistingTextUiEvaluation';

const clearFixture = new URL('../../../../../validation/existing-text/fixtures/clear-input.pdf', import.meta.url);
const sourceClip = '40 560 500 90 re W* n';
const revision = 'proof-revision';
const span = buildExistingTextSpan({ revisionId: revision, pageId: 'page-2', pageIndex: 1 }, {
  sourceIndex: 1, text: 'TAG.', direction: 'ltr', width: 25.668456, height: 11,
  transform: [11, 0, 0, 11, 60, 600], fontName: 'g_d0_f2', hasEol: true,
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
