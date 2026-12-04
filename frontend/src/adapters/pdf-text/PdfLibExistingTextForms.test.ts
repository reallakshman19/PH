// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { multiplyTransforms } from '@/core/pdf-content-stream';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { createExistingTextEditIntent } from '@/core/existing-text/model';
import { validateReplaceExistingTextCommandPayload } from '@/core/existing-text/commandValidation';
import { extractSourceSpans } from './__tests__/existingTextSourceFixture';
import { readExistingTextPageContentStreamsFromDocument } from './PdfLibExistingTextContentStreams';
import { planExistingFormTextEdit } from './PdfLibExistingTextForms';
import { applySimpleExistingTextReplacementToDocument } from './PdfLibExistingTextReplacement';
import { evaluateExistingTextUiCapability } from './PdfLibExistingTextUiEvaluation';

const revision = 'nested-shared-test';
const label = 'ORIGINAL LABEL';
const replacement = 'Short label';

async function formPdf(options: { ambiguous?: boolean; clipped?: boolean; explicitClip?: boolean; tagged?: boolean; directOverlap?: boolean } = {}) {
  const lib = await pdfLib();
  const document = await lib.PDFDocument.create();
  const page = document.addPage([700, 680]);
  const second = document.addPage([700, 680]);
  const font = await document.embedFont(lib.StandardFonts.Helvetica);
  const leafText = 'BT /F 12 Tf 1 0 0 1 22 27 Tm (ORIGINAL LABEL) Tj [-3400] TJ (CURSOR CONTROL) Tj ET\n';
  const leaf = document.context.register(document.context.flateStream(
    (options.explicitClip ? 'q 0 0 215 60 re W n\n' : '') + leafText + (options.explicitClip ? 'Q\n' : ''), {
      Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 240, options.clipped ? 30 : 90],
      Resources: { Font: { F: font.ref } },
      ...(options.tagged && { StructParents: 1 }),
    },
  ));
  const assemblyText = 'q 1 0.1 0.12 1 17 22 cm /Inner Do Q\n';
  const assembly = document.context.register(document.context.flateStream(assemblyText, {
    Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 270, 150],
    Matrix: [0.8, 0.6, -0.6, 0.8, 0, 0], Resources: { XObject: { Inner: leaf } },
  }));
  const resources = document.context.register(document.context.obj({ Font: { F: font.ref }, XObject: { Assembly: assembly } }));
  const commonStart = document.context.register(document.context.flateStream('q 1 0 0 1 90 365 cm\n'));
  const overlapMatrix = multiplyTransforms([1, 0, 0, 1, 22, 27], multiplyTransforms(
    [1, 0.1, 0.12, 1, 17, 22], [0.8, 0.6, -0.6, 0.8, 90, 365],
  )).map(n => lib.PDFNumber.of(n).toString()).join(' ');
  const sharedContents = document.context.register(document.context.flateStream(
    '/Assembly Do Q\nq 1 0 0 1 ' + (options.ambiguous ? '90 365' : '350 180') + ' cm /Assembly Do Q\n' +
      (options.directOverlap ? `BT /F 12 Tf ${overlapMatrix} Tm (ORIGINAL LABEL) Tj ET\n` : ''),

  ));
  const contents = document.context.register(document.context.obj([commonStart, sharedContents]));
  for (const sheet of [page, second]) {
    sheet.node.set(lib.PDFName.of('Resources'), resources);
    sheet.node.set(lib.PDFName.of('Contents'), contents);
  }
  return { bytes: await document.save(), lib, leaf, assembly, resources, contents, sharedContents };
}

async function planned(bytes: Uint8Array, selectionBytes = bytes) {
  const lib = await pdfLib();
  const doc = await lib.PDFDocument.load(bytes);
  const spans = await extractSourceSpans(selectionBytes, revision);
  const span = spans.find(item => item.text === label)!;
  const intent = { ...createExistingTextEditIntent(span, replacement), nativeFontEdit: true as const };
  const content = readExistingTextPageContentStreamsFromDocument(doc, 0, lib);
  return { doc, lib, span, spans, intent, result: planExistingFormTextEdit(doc, lib, content, span, intent) };
}

describe('native shared PDF Form occurrences', () => {
  it('copies only the selected nested occurrence and retains both the old cursor and the other page', async () => {
    const fixture = await formPdf();
    const { doc, lib, span, spans, intent, result } = await planned(fixture.bytes);
    expect(spans.filter(item => item.text === label)).toHaveLength(2);
    expect(result.kind).toBe('editable');
    if (result.kind !== 'editable') throw new Error(JSON.stringify(result));
    const { provenance } = result.plan;
    expect(provenance.formPath).toMatchObject([{ streamIndex: 1, formName: 'Assembly' }, { formName: 'Inner' }]);
    expect(validateReplaceExistingTextCommandPayload({ schemaVersion: 1, span, intent, provenance }, revision)).toEqual([]);
    const native = await evaluateExistingTextUiCapability({ pdfBytes: fixture.bytes, currentRevisionId: revision, span, replacementText: replacement });
    expect(native).toMatchObject({ status: 'native', provenance, intent: { nativeFontEdit: true } });
    const resultBytes = await applySimpleExistingTextReplacementToDocument(doc, lib, { currentRevisionId: revision, span, intent, provenance });
    expect(resultBytes.proof).toMatchObject({ contentTopology: 'array-indirect', targetStreamIndirect: true });
    const final = await doc.save();
    const after = await extractSourceSpans(final, revision);
    expect(after.find(item => item.text === replacement)?.transform).toEqual(span.transform);
    expect(after.filter(item => item.text === label).map(item => item.transform))
      .toEqual(spans.filter(item => item.text === label).slice(1).map(item => item.transform));
    expect(after.filter(item => item.text === 'CURSOR CONTROL').map(item => item.transform))
      .toEqual(spans.filter(item => item.text === 'CURSOR CONTROL').map(item => item.transform));
    const reopened = await lib.PDFDocument.load(final);
    expect(reopened.getPage(1).node.get(lib.PDFName.of('Contents'))?.toString()).toBe(fixture.contents.toString());
    expect(reopened.getPage(1).node.get(lib.PDFName.of('Resources'))?.toString()).toBe(fixture.resources.toString());
    const originalDoc = await lib.PDFDocument.load(fixture.bytes);
    for (const original of [fixture.leaf, fixture.assembly, fixture.sharedContents]) {
      const oldStream = originalDoc.context.lookup(original);
      const newStream = reopened.context.lookup(original);
      if (!(oldStream instanceof lib.PDFRawStream) || !(newStream instanceof lib.PDFRawStream)) {
        throw new Error('A shared source stream is missing from the saved document.');
      }
      expect(lib.decodePDFRawStream(newStream).decode()).toEqual(lib.decodePDFRawStream(oldStream).decode());
    }
  });

  it('rejects a shifted occurrence anchor before publishing any stream or alias', async () => {
    const fixture = await formPdf();
    const { doc, lib, span, intent, result } = await planned(fixture.bytes);
    if (result.kind !== 'editable') throw new Error(JSON.stringify(result));
    const provenance = result.plan.provenance;
    const shifted = provenance.formPath!.map((link, index) => index === 0
      ? { ...link, operandStart: link.operandStart + 1 } : link);
    const page = doc.getPage(0).node;
    const prior = page.get(lib.PDFName.of('Contents'));
    await expect(applySimpleExistingTextReplacementToDocument(doc, lib, {
      currentRevisionId: revision, span, intent, provenance: { ...provenance, formPath: shifted },
    })).rejects.toThrow(/occurrence changed/);
    expect(page.get(lib.PDFName.of('Contents'))).toBe(prior);
  });

  it.each(['ambiguous', 'clipped', 'explicitClip', 'tagged', 'directOverlap'] as const)(
    'preserves the original rather than guessing when the Form is %s',
    async option => {
      const safe = await formPdf();
      const unsafe = await formPdf({ [option]: true });
      const { doc, lib, span, intent, result } = await planned(unsafe.bytes, safe.bytes);
      expect(result.kind).toBe('unsafe');
      const safeMatch = await planned(safe.bytes);
      if (safeMatch.result.kind !== 'editable') throw new Error(JSON.stringify(safeMatch.result));
      const page = doc.getPage(0).node;
      const before = page.get(lib.PDFName.of('Contents'));
      await expect(applySimpleExistingTextReplacementToDocument(doc, lib, {
        currentRevisionId: revision, span, intent, provenance: safeMatch.result.plan.provenance,
      })).rejects.toThrow(/occurrence changed/);
      expect(page.get(lib.PDFName.of('Contents'))).toBe(before);
    },
  );
});
