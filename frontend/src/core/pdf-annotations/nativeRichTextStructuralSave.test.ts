import { describe, expect, it } from 'vitest';
import { pdfLibMutationEngine } from '@/adapters/pdf-mutation/PdfLibMutationEngine';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { composeCommittedPdf, composeEditablePdf } from '@/core/document/commitPipeline';
import type { PdfAnnotation } from '@/core/annotations/types';
import { useAnnotationStore } from '@/core/annotations/store';
import { useSessionStore } from '@/core/session/store';
import { composeArchivalSourcePdf } from '@/core/pdfa/composeArchivalSource';
import { readNativePdfAnnotations } from './nativeAnnotationReader';

async function replacedSheets(unsupported = false) {
  const lib = await import('pdf-lib');
  const key = lib.PDFName.of;
  const pdf = await lib.PDFDocument.create();
  const sheet = pdf.addPage([300, 400]);
  pdf.addPage([100, 120]);
  pdf.addPage([110, 120]);
  const rich = '<body xmlns="http://www.w3.org/1999/xhtml"><p>'
    + (unsupported ? '<strong>Source note</strong>' : 'Source note') + '</p></body>';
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
    const retainedAnnots = reopened.getPage(0).node.lookup(key('Annots'), lib.PDFArray);
    const priorRevision = await lib.PDFDocument.load(baseBytes);
    const sourceAnnots = priorRevision.getPage(0).node.lookup(key('Annots'), lib.PDFArray);
    expect(retainedAnnots.get(0).toString()).toBe(sourceAnnots.get(0).toString());
    const dict = retainedAnnots.lookup(0, lib.PDFDict);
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

  it('preserves an imported cloud-style polygon without inferring a geometry edit', async () => {
    const { lib, key } = await replacedSheets();
    const doc = await lib.PDFDocument.create();
    const page = doc.addPage([300, 400]);
    const artwork = doc.context.register(doc.context.flateStream('q 1 0 0 RG 0 0 100 50 re S Q', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 50], Resources: {},
    }));
    const polygon = doc.context.register(doc.context.obj({
      Type: 'Annot', Subtype: 'Polygon', Rect: [20, 30, 120, 80], P: page.ref,
      NM: lib.PDFString.of('cloud-border-polygon'), Vertices: [20, 30, 120, 30, 70, 80],
      BE: { S: 'C', I: 2 }, AP: { N: artwork },
    }));
    page.node.set(key('Annots'), doc.context.obj([polygon]));
    const baseBytes = await doc.save();
    const { annotations } = await readNativePdfAnnotations(baseBytes);
    expect(annotations[0]?.type).toBe('shape-polygon');
    const auth = { sourceRevision: await FileAdapter.hashBytes(baseBytes), sourcePageIds: ['p1'], tombstones: [] };
    const input = { baseBytes, annotations, writerElements: [], replaceManagedAnnotations: true, nativeDeletionAuthorization: auth };
    const exported = await composeEditablePdf(input);
    const output = await lib.PDFDocument.load(exported.bytes);
    const root = output.getPage(0).node.lookup(key('Annots'), lib.PDFArray).lookup(0, lib.PDFDict);
    const outBorder = root.lookup(key('BE'), lib.PDFDict);
    expect(outBorder.lookup(key('I'), lib.PDFNumber).asNumber()).toBe(2);
    expect(outBorder.lookup(key('S'), lib.PDFName).decodeText()).toBe('C');
    expect(root.lookup(key('AP'), lib.PDFDict).lookup(key('N'), lib.PDFStream).getContents())
      .toEqual(doc.context.lookup(artwork, lib.PDFStream).getContents());
    const wrong = { ...annotations[0]!, rect: { ...annotations[0]!.rect, x: 88 } };
    await expect(composeEditablePdf({ ...input, annotations: [wrong] })).rejects.toThrow('without issued user history for: rect');
  });

  it('saves the replacement pages and other edits while retaining a blocked original annotation', async () => {
    const { lib, key, rich, cached, baseBytes, nativeDeletionAuthorization } = await replacedSheets(true);
    const hash = await FileAdapter.hashBytes(baseBytes);
    const blocked: PdfAnnotation = { ...cached, data: { ...cached.data, text: 'Pending text',
      nativeInterop: { fidelityClass: 'MUTATED_USER_EDIT', reason: 'USER_EDITED', richText: true },
    } };
    const note: PdfAnnotation = { id: 'new-note', type: 'comment', pageNumber: 3,
      rect: { x: 25, y: 25, width: 22, height: 22 },
      data: { text: 'This supported edit must survive' }, createdAt: 1, updatedAt: 1,
    };
    const auth = { ...nativeDeletionAuthorization, verifiedEditFields: [{
      field: 'text' as const, sourceRef: blocked.data.nativeSourceRef!, pageNumber: 1, value: 'Pending text',
    }] };
    const input = { baseBytes, annotations: [blocked, note], writerElements: [],
      replaceManagedAnnotations: true, nativeDeletionAuthorization: auth };
    await expect(composeEditablePdf(input)).rejects.toThrow('unsupported structure');
    await expect(composeEditablePdf({ ...input, preserveUnsupportedNativeEdits: true,
      nativeDeletionAuthorization: { ...auth, verifiedEditFields: [] },
    })).rejects.toThrow('without issued user history');
    const composed = await composeEditablePdf({ ...input, preserveUnsupportedNativeEdits: true });
    expect(composed.deferredNativeEdits).toEqual([{
      annotationId: 'retained-note', pageNumber: 1, type: 'textbox',
      reason: 'Cannot safely edit native rich text: unsupported structure.',
    }]);
    const reopened = await lib.PDFDocument.load(composed.bytes);
    expect(reopened.getPages().map(p => p.getWidth())).toEqual([300, 200, 230]);
    const source = await lib.PDFDocument.load(baseBytes);
    const rootAt = (d: typeof source) => d.getPage(0).node.lookup(key('Annots'), lib.PDFArray);
    expect(rootAt(reopened).get(0).toString()).toBe(rootAt(source).get(0).toString());
    const original = rootAt(reopened).lookup(0, lib.PDFDict);
    expect(original.lookup(key('RC'), lib.PDFHexString).decodeText()).toBe(rich);
    expect(original.lookup(key('Contents'), lib.PDFString).decodeText()).toBe('Source note');
    const reread = await readNativePdfAnnotations(composed.bytes);
    expect(reread.annotations).toEqual(expect.arrayContaining([expect.objectContaining({
      id: 'new-note', pageNumber: 3, data: expect.objectContaining({ text: 'This supported edit must survive' }),
    })]));
    const flat = await composeCommittedPdf({ ...input, preserveUnsupportedNativeEdits: true });
    expect(flat.deferredNativeEdits).toEqual(composed.deferredNativeEdits);
    const flatDoc = await lib.PDFDocument.load(flat.bytes);
    expect(flatDoc.getPage(0).node.has(key('Annots'))).toBe(false);
    expect(flatDoc.getPage(0).node.Resources()!.has(key('XObject'))).toBe(true);
    expect(blocked.data.text).toBe('Pending text');
    expect(await FileAdapter.hashBytes(baseBytes)).toBe(hash);
  });

  it('retains more than 32 unsupported originals in a single save while preserving a supported edit', async () => {
    const lib=await import('pdf-lib'), key=lib.PDFName.of;
    const doc=await lib.PDFDocument.create(),page=doc.addPage([300,800]);
    const refs=[];
    for(let i=0;i<35;i++)refs.push(doc.context.register(doc.context.obj({
      Type:'Annot',Subtype:'FreeText',Rect:[10,10+i*20,180,28+i*20],P:page.ref,
      NM:lib.PDFString.of('unsupported-'+i),Contents:lib.PDFString.of('Original'),
      RC:lib.PDFHexString.fromText('<body><p><strong>Original</strong></p></body>'),
      DA:lib.PDFString.of('/Helv 9 Tf 0 0 0 rg'),
    })));
    page.node.set(key('Annots'),doc.context.obj(refs));
    const baseBytes=await doc.save();
    const {annotations:original}=await readNativePdfAnnotations(baseBytes);
    expect(original).toHaveLength(35);
    const annotations:PdfAnnotation[]=original.map(a=>({...a,data:{...a.data,text:'Pending',nativeInterop:{fidelityClass:'MUTATED_USER_EDIT',reason:'USER_EDITED',richText:true}}}));
    annotations.push({id:'supported',type:'comment',pageNumber:1,rect:{x:200,y:30,width:20,height:20},data:{text:'Keep this edit'},createdAt:1,updatedAt:1});
    const nativeDeletionAuthorization={sourceRevision:await FileAdapter.hashBytes(baseBytes),sourcePageIds:['page'],tombstones:[],
      verifiedEditFields:original.map(a=>({pageNumber:1,sourceRef:a.data.nativeSourceRef!,field:'text' as const,value:'Pending'}))};
    const result=await composeEditablePdf({baseBytes,annotations,writerElements:[],replaceManagedAnnotations:true,nativeDeletionAuthorization,preserveUnsupportedNativeEdits:true});
    expect(result.deferredNativeEdits).toHaveLength(35);
    const reopened=(await readNativePdfAnnotations(result.bytes)).annotations;
    expect(reopened.filter(a=>a.data.text==='Original')).toHaveLength(35);
    expect(reopened.some(a=>a.id==='supported'&&a.data.text==='Keep this edit')).toBe(true);
  });

  it('does not allow a stale cache to authorize replacing real source text', async () => {
    const { cached, baseBytes, nativeDeletionAuthorization } = await replacedSheets();
    const candidate = { ...cached, data: { ...cached.data, text: 'Prior cached note' } };
    await expect(composeEditablePdf({ baseBytes, annotations: [candidate], writerElements: [],
      replaceManagedAnnotations: true, nativeDeletionAuthorization })).rejects.toThrow('without issued user history for: text');
  });
});
