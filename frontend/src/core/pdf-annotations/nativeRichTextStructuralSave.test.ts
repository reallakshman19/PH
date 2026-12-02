import { describe, expect, it } from 'vitest';
import { pdfLibMutationEngine } from '@/adapters/pdf-mutation/PdfLibMutationEngine';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { composeCommittedPdf, composeEditablePdf } from '@/core/document/commitPipeline';
import { useAnnotationStore } from '@/core/annotations/store';
import { useSessionStore } from '@/core/session/store';
import { composeArchivalSourcePdf } from '@/core/pdfa/composeArchivalSource';
import { readNativePdfAnnotations } from './nativeAnnotationReader';

async function replacedSheets() {
  const lib = await import('pdf-lib');
  const key = lib.PDFName.of;
  const pdf = await lib.PDFDocument.create();
  const sheet = pdf.addPage([300, 400]);
  pdf.addPage([100, 120]);
  pdf.addPage([110, 120]);
  const rich = '<body xmlns="http://www.w3.org/1999/xhtml"><p>Source note</p></body>';
  const art = 'q 0.5 0 0 RG 2 w 3 4 110 15 re S Q';
  const appearance = pdf.context.register(pdf.context.flateStream(art, {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 120, 24], Resources: {},
  }));
  const note = pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'FreeText', Rect: [30, 100, 150, 124], P: sheet.ref,
    NM: lib.PDFString.of('retained-note'), Contents: lib.PDFString.of('Source note'),
    RC: lib.PDFHexString.fromText(rich), DA: lib.PDFString.of('/Helv 12 Tf 0 0 0 rg'),
    DS: lib.PDFString.of('font: 12pt Helvetica'), AP: { N: appearance },
  }));
  sheet.node.set(key('Annots'), pdf.context.obj([note]));
  const original = await pdf.save();
  const parsed = (await readNativePdfAnnotations(original)).annotations[0]!;
  const oldInterop = { ...parsed.data.nativeInterop!,
    protectedSnapshot: { ...parsed.data.nativeInterop!.protectedSnapshot!, text: 'Prior cached note' },
  };
  const cached = { ...parsed, data: { ...parsed.data, nativeInterop: oldInterop } };
  const donor = await lib.PDFDocument.create();
  donor.addPage([200, 280]);
  donor.addPage([230, 280]);
  const mutation = await pdfLibMutationEngine.open({ bytes: original });
  await mutation.removePages([1, 2]);
  await mutation.insertPdf(1, await donor.save());
  const { bytes: baseBytes } = await mutation.commit();
  const nativeDeletionAuthorization = {
    sourceRevision: await FileAdapter.hashBytes(baseBytes), sourcePageIds: ['first', 'new-1', 'new-2'], tombstones: [],
  };
  return { lib, key, rich, cached, baseBytes, nativeDeletionAuthorization, original };
}

describe('native rich text after replacing trailing sheets', () => {
  it('editable and flattened saves use the retained PDF source, not stale snapshot text', async () => {
    const { lib, key, rich, cached, baseBytes, nativeDeletionAuthorization, original } = await replacedSheets();
    const beforeHash = await FileAdapter.hashBytes(baseBytes);
    const input = { baseBytes, annotations: [cached], writerElements: [],
      replaceManagedAnnotations: true, nativeDeletionAuthorization };
    const editable = await composeEditablePdf(input);
    const reopened = await lib.PDFDocument.load(editable.bytes);
    expect(reopened.getPages().map(p => p.getWidth())).toEqual([300, 200, 230]);
    const dict = reopened.getPage(0).node.lookup(key('Annots'), lib.PDFArray).lookup(0, lib.PDFDict);
    expect(dict.lookup(key('RC'), lib.PDFHexString).decodeText()).toBe(rich);
    expect(dict.lookup(key('Contents'), lib.PDFString).decodeText()).toBe('Source note');
    const source = await lib.PDFDocument.load(original);
    const sourceDict = source.getPage(0).node.lookup(key('Annots'), lib.PDFArray).lookup(0, lib.PDFDict);
    const stream = (d: typeof dict) => d.lookup(key('AP'), lib.PDFDict).lookup(key('N'), lib.PDFStream).getContents();
    expect(stream(dict)).toEqual(stream(sourceDict));
    const flattened = await composeCommittedPdf(input);
    const flat = await lib.PDFDocument.load(flattened.bytes);
    expect(flat.getPages().map(p => p.getWidth())).toEqual([300, 200, 230]);
    expect(flat.getPage(0).node.has(key('Annots'))).toBe(false);
    const usedObjects = flat.getPage(0).node.Resources()!.lookup(key('XObject'), lib.PDFDict);
    expect(usedObjects.entries().some(([, ref]) =>
      Array.from(flat.context.lookup(ref, lib.PDFStream).getContents()).join(',')
        === Array.from(stream(sourceDict)).join(','))).toBe(true);
    expect(await FileAdapter.hashBytes(baseBytes)).toBe(beforeHash);
  });

  it('the PDF/A source uses the same preservation path without changing the session', async () => {
    const { lib, key, cached, baseBytes, nativeDeletionAuthorization } = await replacedSheets();
    const documentKey = nativeDeletionAuthorization.sourceRevision;
    useSessionStore.setState({ workingBytes: baseBytes, documentKey, fileName: 'replacement.pdf' });
    useAnnotationStore.getState().setAnnotations([cached]);
    useAnnotationStore.setState({ hydratedDocumentKey: documentKey, nativeIntegrity: { documentKey, status: 'COMPLETE' } });
    try {
      const { bytes, fileName } = await composeArchivalSourcePdf({
        targetConformance: 'PDFA_2B', flattenAnnotations: true, rasterizeTransparentPagesFor1b: false,
      });
      expect(fileName).toBe('replacement.pdf');
      const intermediate = await lib.PDFDocument.load(bytes);
      expect(intermediate.getPages().map(p => p.getWidth())).toEqual([300, 200, 230]);
      expect(intermediate.getPage(0).node.has(key('Annots'))).toBe(false);
      expect(useSessionStore.getState().workingBytes).toBe(baseBytes);
      expect(useAnnotationStore.getState().annotations[0]?.data.nativeInterop?.protectedSnapshot?.text).toBe('Prior cached note');
    } finally {
      useSessionStore.getState().clearDocument();
      useAnnotationStore.getState().setAnnotations([]);
    }
  });

  it('does not allow a stale cache to authorize replacing real source text', async () => {
    const { cached, baseBytes, nativeDeletionAuthorization } = await replacedSheets();
    const candidate = { ...cached, data: { ...cached.data, text: 'Prior cached note' } };
    await expect(composeEditablePdf({ baseBytes, annotations: [candidate], writerElements: [],
      replaceManagedAnnotations: true, nativeDeletionAuthorization })).rejects.toThrow('without issued user history for: text');
  });
});
