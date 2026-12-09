// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { multiplyTransforms } from '@/core/pdf-content-stream';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { listNativeFormTextSourceItems } from './nativeFormTextCatalog';
import { nativeTextSpanId } from '@/core/existing-text/nativeTextSourceCatalog';
import { buildExistingTextSpan, createExistingTextEditIntent } from '@/core/existing-text/model';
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

describe('physical Form source selection and write ownership', () => {
  async function boundFixture(options: Parameters<typeof formPdf>[0] = {}) {
    const fixture = await formPdf(options);
    const { lib, bytes } = fixture;
    const doc = await lib.PDFDocument.load(bytes);
    const context = { revisionId: revision, pageId: 'page-0', pageIndex: 0 };
    const content = readExistingTextPageContentStreamsFromDocument(doc, 0, lib);
    const spans = listNativeFormTextSourceItems(doc, lib, content, context).map(item => buildExistingTextSpan(context, item));
    return { fixture, doc, lib, context, content, spans, labels: spans.filter(span => span.text === label) };
  }

  it('distinguishes coincident uses of the same nested Form and edits only the selected occurrence', async () => {
    const { fixture, doc, lib, context, content, labels } = await boundFixture({ ambiguous: true });
    expect(labels).toHaveLength(2);
    expect(labels[0].transform).toEqual(labels[1].transform);
    expect(labels[0].id).not.toBe(labels[1].id);
    expect(labels[0].nativeSource!.formPath![0].operandStart).not.toBe(labels[1].nativeSource!.formPath![0].operandStart);
    const span = labels[1], intent = { ...createExistingTextEditIntent(span, replacement), nativeFontEdit: true as const };
    const capability = await evaluateExistingTextUiCapability({ pdfBytes: fixture.bytes, currentRevisionId: revision, span, replacementText: replacement });
    expect(capability.status).toBe('native');
    const result = planExistingFormTextEdit(doc, lib, content, span, intent);
    if (result.kind !== 'editable') throw new Error(JSON.stringify(result));
    expect(result.plan.provenance.formPath).toEqual(span.nativeSource!.formPath);
    await applySimpleExistingTextReplacementToDocument(doc, lib, { currentRevisionId: revision, span, intent, provenance: result.plan.provenance });
    const final = await doc.save();
    const reopened = await lib.PDFDocument.load(final);
    const after = listNativeFormTextSourceItems(reopened, lib, readExistingTextPageContentStreamsFromDocument(reopened, 0, lib), context);
    expect(after.filter(item => item.text === label)).toHaveLength(1);
    expect(after.filter(item => item.text === replacement)).toHaveLength(1);
    expect(after.filter(item => item.text === 'CURSOR CONTROL')).toHaveLength(2);
    expect(reopened.getPage(1).node.get(lib.PDFName.of('Contents'))?.toString()).toBe(fixture.contents.toString());
    for (const ref of [fixture.leaf, fixture.assembly, fixture.sharedContents]) {
      const original = (await lib.PDFDocument.load(fixture.bytes)).context.lookup(ref);
      const saved = reopened.context.lookup(ref);
      if (!(original instanceof lib.PDFRawStream) || !(saved instanceof lib.PDFRawStream)) throw new Error('Missing shared object');
      expect(lib.decodePDFRawStream(saved).decode()).toEqual(lib.decodePDFRawStream(original).decode());
    }
  });

  it('uses physical Form identity even with a coincident direct page show', async () => {
    const { doc, lib, content, labels } = await boundFixture({ directOverlap: true });
    const span = labels[0], intent = createExistingTextEditIntent(span, replacement);
    const result = planExistingFormTextEdit(doc, lib, content, span, intent);
    expect(result.kind).toBe('editable');
  });

  it.each(['path', 'operator', 'revision'] as const)('does not reverse-match another Form on %s drift', async field => {
    const { doc, lib, content, labels } = await boundFixture({ ambiguous: true });
    const original = labels[0], source = original.nativeSource!;
    const changed = field === 'path' ? { ...source, formPath: source.formPath!.map((link, i) => i === 0 ? { ...link, operandStart: link.operandStart + 1 } : link) } :
      field === 'operator' ? { ...source, operatorStart: source.operatorStart + 1 } : { ...source, revisionId: 'stale' };
    const span = { ...original, nativeSource: changed, id: nativeTextSpanId(changed) };
    const intent = createExistingTextEditIntent(span, replacement);
    expect(planExistingFormTextEdit(doc, lib, content, span, intent)).toHaveProperty('kind', 'unsafe');
  });

  it('keeps untouched cursor and extraction positions after saving a distinct nested occurrence', async () => {
    const { fixture, doc, lib, content, labels } = await boundFixture();
    const span = labels[0], intent = { ...createExistingTextEditIntent(span, replacement), nativeFontEdit: true as const };
    const result = planExistingFormTextEdit(doc, lib, content, span, intent);
    if (result.kind !== 'editable') throw new Error(JSON.stringify(result));
    const before = await extractSourceSpans(fixture.bytes, revision);
    await applySimpleExistingTextReplacementToDocument(doc, lib, { currentRevisionId: revision, span, intent, provenance: result.plan.provenance });
    const after = await extractSourceSpans(await doc.save(), revision);
    expect(after.filter(item => item.text === label)).toHaveLength(1);
    expect(after.find(item => item.text === replacement)?.transform).toEqual(span.transform);
    expect(after.filter(item => item.text === 'CURSOR CONTROL').map(item => item.transform)).toEqual(before.filter(item => item.text === 'CURSOR CONTROL').map(item => item.transform));
  });
});
