// @vitest-environment node
import * as lib from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { useSessionStore } from '@/core/session/store';
import { captureDocumentMutationOwner } from '@/core/session/mutationOwner';
import { capturePublicationState } from '@/core/document/publicationState';
import { applyAcroFormUpdatesToPdf } from './acroFormEngine';
import { prepareAcroFormPublication, useAcroFormStore } from './store';

const forms = () => useAcroFormStore.getState();
const session = () => useSessionStore.getState();
const key = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const save = (doc: lib.PDFDocument) => doc.save({ useObjectStreams: false });

async function fixture(value = 'SOURCE') {
  const doc = await lib.PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const control = doc.addPage([500, 400]);
  page.drawText('NATIVE SOURCE', { x: 50, y: 710 });
  control.drawText('UNCHANGED CONTROL', { x: 40, y: 300 });
  const field = doc.getForm().createTextField('tag');
  field.setText(value);
  field.addToPage(page, { x: 50, y: 320, width: 140, height: 24 });
  return save(doc);
}
async function open(bytes: Uint8Array, pageCount = 2) {
  session().openDocument({ documentKey: key(bytes), bytes, fileName: 'form.pdf', pageCount });
  await forms().hydrateFromBytes(key(bytes), bytes);
}
async function change(bytes: Uint8Array, mutate: (doc: lib.PDFDocument) => void) {
  const doc = await lib.PDFDocument.load(bytes);
  mutate(doc);
  return save(doc);
}
function commit(bytes: Uint8Array, pageCount = 2) {
  session().commitMutation({ bytes, documentKey: key(bytes), pageCount });
}
async function advance(bytes: Uint8Array, pageCount = 2) {
  commit(bytes, pageCount);
  await prepareAcroFormPublication(captureDocumentMutationOwner());
}
function nativePaint(doc: lib.PDFDocument) {
  doc.getPage(0).drawText('NATIVE EDIT', { x: 50, y: 650 });
}
async function assertPublishedValue(bytes: Uint8Array, expected: string) {
  const reopened = await lib.PDFDocument.load(bytes);
  expect(reopened.getForm().getTextField('tag').getText()).toBe(expected);
}
async function published() {
  const snapshot = capturePublicationState();
  return applyAcroFormUpdatesToPdf(session().workingBytes!, snapshot.formFieldValues ?? {});
}
async function controlStream(bytes: Uint8Array) {
  const doc = await lib.PDFDocument.load(bytes);
  const node = doc.getPage(1).node;
  const content = node.lookup(lib.PDFName.of('Contents'));
  const refs = content instanceof lib.PDFArray ? content.asArray() : [node.get(lib.PDFName.of('Contents'))!];
  return refs.map(ref => {
    const stream = doc.context.lookup(ref);
    if (!(stream instanceof lib.PDFRawStream)) throw Error('Expected real control stream');
    return Array.from(lib.decodePDFRawStream(stream).decode());
  });
}
afterEach(() => {
  forms().clearForm();
  session().clearDocument();
});

describe('physical AcroForm ownership across native revisions', () => {
  it.each([false, true])('retains unsaved/saved user value across real native content revision (receipt=%s)', async receipt => {
    const source = await fixture();
    await open(source);
    forms().setFieldValue('tag', 'USER');
    if (receipt) forms().markSaved();
    const next = await change(source, nativePaint);
    await advance(next);
    expect(forms().sourceValues.tag).toBe('SOURCE');
    expect(forms().values.tag).toBe('USER');
    expect(forms().dirtyFieldNames).toEqual(receipt ? [] : ['tag']);
    const output = await published();
    await assertPublishedValue(output, 'USER');
    // Critical negative control: exporting working bytes alone loses the delta.
    await expect(assertPublishedValue(next, 'USER')).rejects.toThrow();
    expect(await controlStream(output)).toEqual(await controlStream(source));
    const flat = await applyAcroFormUpdatesToPdf(next, forms().getPublicationFieldValues(), { flatten: true });
    const read = await getDocument({ data: flat.slice() }).promise;
    try {
      const text = (await (await read.getPage(1)).getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' ');
      expect(text).toContain('USER');
      expect(text).toContain('NATIVE EDIT');
    } finally { await read.destroy(); }
  });

  it('preserves reset to last disk receipt, not the source value', async () => {
    const source = await fixture(); await open(source);
    forms().setFieldValue('tag', 'RECEIPT'); forms().markSaved();
    forms().setFieldValue('tag', 'DRAFT');
    await advance(await change(source, nativePaint));
    expect(forms().values.tag).toBe('DRAFT');
    forms().resetFormValues();
    expect(forms().values.tag).toBe('RECEIPT');
    expect(forms().getPublicationFieldValues()).toEqual({ tag: 'RECEIPT' });
    await assertPublishedValue(await published(), 'RECEIPT');
  });

  it('preserves a newer unsaved draft when source incorporates the disk receipt', async () => {
    const source = await fixture(); await open(source);
    forms().setFieldValue('tag', 'RECEIPT'); forms().markSaved();
    forms().setFieldValue('tag', 'DRAFT');
    await advance(await change(source, doc => doc.getForm().getTextField('tag').setText('RECEIPT')));
    expect(forms().sourceValues.tag).toBe('RECEIPT');
    expect(forms().initialValues.tag).toBe('RECEIPT');
    expect(forms().values.tag).toBe('DRAFT');
    expect(forms().dirtyFieldNames).toEqual(['tag']);
    await assertPublishedValue(await published(), 'DRAFT');
  });

  it('does not override an independently changed source field value', async () => {
    const source = await fixture(); await open(source);
    forms().setFieldValue('tag', 'DRAFT');
    await advance(await change(source, doc => doc.getForm().getTextField('tag').setText('NEW SOURCE')));
    expect(forms().values.tag).toBe('NEW SOURCE');
    expect(forms().getPublicationFieldValues()).toEqual({});
    await assertPublishedValue(await published(), 'NEW SOURCE');
  });

  it.each(['crop', 'rotate', 'reorder'] as const)('carries physical field through %s with refreshed widget geometry', async operation => {
    const source = await fixture(); await open(source);
    const prior = forms().fields[0]!;
    expect(prior.sourceRef).toBeTruthy();
    expect(prior.widgets[0]?.sourceRef).toBeTruthy();
    forms().setFieldValue('tag', 'PRESERVE');
    const next = await change(source, doc => {
      const page = doc.getPage(0);
      if (operation === 'crop') page.setCropBox(20, 30, 500, 700);
      if (operation === 'rotate') page.setRotation(lib.degrees(90));
      if (operation === 'reorder') { doc.removePage(0); doc.insertPage(1, page); }
    });
    await advance(next);
    const field = forms().fields[0]!;
    expect(field.sourceRef).toBe(prior.sourceRef);
    expect(field.widgets[0]?.sourceRef).toBe(prior.widgets[0]?.sourceRef);
    if (operation === 'reorder') expect(field.widgets[0]?.pageNumber).toBe(2);
    else expect(field.widgets[0]?.rect).not.toEqual(prior.widgets[0]?.rect);
    await assertPublishedValue(await published(), 'PRESERVE');
  });

  it('does not resurrect a deleted field or its deleted page', async () => {
    const source = await fixture(); await open(source);
    forms().setFieldValue('tag', 'REMOVED');
    await advance(await change(source, doc => {
      const form = doc.getForm(); form.removeField(form.getTextField('tag')); doc.removePage(0);
    }), 1);
    expect(forms().fields).toHaveLength(0);
    expect(forms().getPublicationFieldValues()).toEqual({});
    expect((await lib.PDFDocument.load(await published())).getForm().getFields()).toHaveLength(0);
  });

  it('keeps a saved form receipt across undo and redo of a native revision', async () => {
    const source = await fixture(); await open(source);
    forms().setFieldValue('tag', 'RECEIPT'); forms().markSaved();
    const next = await change(source, nativePaint);
    for (const bytes of [next, source, next]) {
      await advance(bytes);
      expect(forms().dirtyFieldNames).toEqual([]);
      await assertPublishedValue(await published(), 'RECEIPT');
    }
  });

  it('rejects a replacement field with the same name and a different physical reference', async () => {
    const source = await fixture(); await open(source);
    const ref = forms().fields[0]?.sourceRef;
    forms().setFieldValue('tag', 'WRONG FOR NEW FIELD');
    await advance(await change(source, doc => {
      const form = doc.getForm(); form.removeField(form.getTextField('tag'));
      const replacement = form.createTextField('tag');
      replacement.setText('REPLACEMENT'); replacement.addToPage(doc.getPage(0), { x: 50, y: 320, width: 140, height: 24 });
    }));
    expect(forms().fields[0]?.sourceRef).not.toBe(ref);
    expect(forms().getPublicationFieldValues()).toEqual({});
    await assertPublishedValue(await published(), 'REPLACEMENT');
  });

  it('does not leak a value when reopening the exact same PDF in a new session', async () => {
    const source = await fixture(); await open(source);
    forms().setFieldValue('tag', 'PRIVATE PREVIOUS SESSION');
    session().openDocument({ documentKey: key(source), bytes: source, fileName: 'new.pdf', pageCount: 2 });
    expect(forms().getPublicationFieldValues()).toEqual({});
    await prepareAcroFormPublication(captureDocumentMutationOwner());
    expect(forms().values.tag).toBe('SOURCE');
    await assertPublishedValue(await published(), 'SOURCE');
  });

  it('latest hydration wins and publication never captures the old field model under the new key', async () => {
    const source = await fixture('OLD'); await open(source);
    forms().setFieldValue('tag', 'OLD USER');
    const next = await change(source, nativePaint);
    const other = await fixture('OTHER');
    commit(next);
    const prior = forms().hydrateFromBytes(key(next), next);
    expect(forms().documentKey).toBe(key(source));
    session().openDocument({ documentKey: key(other), bytes: other, fileName: 'other.pdf', pageCount: 2 });
    const latest = forms().hydrateFromBytes(key(other), other);
    expect(forms().getPublicationFieldValues()).toEqual({});
    await Promise.all([prior, latest]);
    expect(forms().documentKey).toBe(key(other));
    expect(forms().values.tag).toBe('OTHER');
    await assertPublishedValue(await published(), 'OTHER');
  });
});
