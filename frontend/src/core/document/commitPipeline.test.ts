import { PDFDocument, degrees } from 'pdf-lib';
import * as pdfLib from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { PdfEditAdapter } from '@/adapters/pdf-edit/PdfEditAdapter';
import { captureIncrementalPdfBaseline, serializeIncrementalPdfUpdate } from '@/core/pdf/incrementalPdfUpdate';

import type { PdfAnnotation } from '@/core/annotations/types';
import { readNativePdfAnnotations } from '@/core/pdf-annotations/nativeAnnotationReader';
import {
  composeCommittedPdf,
  composeEditablePdf,
  makeCommittedDocumentKey,
} from './commitPipeline';

async function createPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 400]);
  return new Uint8Array(await doc.save());
}

const comment: PdfAnnotation = {
  id: 'comment-1',
  type: 'comment',
  pageNumber: 1,
  rect: { x: 20, y: 30, width: 120, height: 40 },
  data: {
    text: 'Keep this editable',
    review: {
      author: 'Reviewer',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_100,
      status: 'open',
      replies: [],
    },
  },
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_100,
};

describe('commit pipeline save semantics', () => {

  it.each(['', '\n', '\r\n'])('keeps exact PDF bytes when Save has no native edits (EOL %j)', async (eol) => {
    const created = await createPdf();
    const tail = Buffer.from(created).toString('latin1').replace(/(?:\r\n|\n|\r)+$/, '');
    const baseBytes = Uint8Array.from(Buffer.from(tail + eol, 'latin1'));
    const result = await composeEditablePdf({
      baseBytes, annotations: [], writerElements: [], replaceManagedAnnotations: true,
    });
    expect(result.pageCount).toBe(1);
    expect(result.bytes).toEqual(baseBytes);
    expect(result.documentKey).toBe(await makeCommittedDocumentKey(baseBytes));
  });

  it('keeps an existing incremental PDF revision byte-for-byte', async () => {
    const original = await createPdf();
    const edited = await PDFDocument.load(original, { updateMetadata: false });
    const baseline = captureIncrementalPdfBaseline(edited, pdfLib, original);
    if (!baseline) throw new Error('Fixture must support an incremental update');
    edited.setTitle('Existing incremental source revision');
    const { bytes: baseBytes } = await serializeIncrementalPdfUpdate(edited, pdfLib, baseline);
    expect(baseBytes.length).toBeGreaterThan(original.length);
    const result = await composeEditablePdf({
      baseBytes, annotations: [], writerElements: [], replaceManagedAnnotations: true,
    });
    expect(result.bytes).toEqual(baseBytes);
    expect((await PDFDocument.load(result.bytes)).getTitle()).toBe('Existing incremental source revision');
  });

  it('does not reserialize a verified unchanged native annotation during Save', async () => {
    const baseBytes = await createPdf();
    const added = await composeEditablePdf({ baseBytes, annotations: [comment], writerElements: [] });
    expect(added.bytes).not.toEqual(baseBytes);
    const { annotations } = await readNativePdfAnnotations(added.bytes);
    expect(annotations).toHaveLength(1);
    const result = await composeEditablePdf({
      baseBytes: added.bytes, annotations, writerElements: [], replaceManagedAnnotations: true,
      nativeDeletionAuthorization: {
        sourceRevision: added.documentKey, sourcePageIds: ['page-1'], tombstones: [],
      },
    });
    expect(result.bytes).toEqual(added.bytes);
    expect(result.documentKey).toBe(added.documentKey);
    expect(result.committedAnnotationCount).toBe(1);
  });
  it('composeEditablePdf preserves annotations as native PDF objects', async () => {
    const baseBytes = await createPdf();

    const result = await composeEditablePdf({
      baseBytes,
      annotations: [comment],
      writerElements: [],
    });

    const imported = await readNativePdfAnnotations(result.bytes);

    expect(result.committedAnnotationCount).toBe(1);
    expect(imported.annotations).toHaveLength(1);
    expect(imported.annotations[0]).toMatchObject({
      id: 'comment-1',
      type: 'comment',
      data: {
        text: 'Keep this editable',
      },
    });
  });

  it('composeCommittedPdf remains the explicit flattened-export path', async () => {
    const baseBytes = await createPdf();

    const result = await composeCommittedPdf({
      baseBytes,
      annotations: [comment],
      writerElements: [],
    });

    const imported = await readNativePdfAnnotations(result.bytes);

    expect(result.committedAnnotationCount).toBe(1);
    expect(imported.annotations).toEqual([]);
  });
});


describe('export page-count reuse', () => {
  it.each([composeEditablePdf, composeCommittedPdf])(
    'uses the serializer count and retains the actual sheet order (%s)',
    async (compose) => {
      const doc = await PDFDocument.create();
      doc.addPage([300, 400]);
      doc.addPage([600, 500]).setRotation(degrees(90));
      const baseBytes = await doc.save();
      const count = vi.spyOn(PdfEditAdapter, 'countPages');
      try {
        const result = await compose({ baseBytes, annotations: [comment], writerElements: [] });
        expect(count).not.toHaveBeenCalled();
        const output = await PDFDocument.load(result.bytes);
        expect(result.pageCount).toBe(2);
        expect(output.getPages().map(page => [page.getWidth(), page.getHeight(), page.getRotation().angle]))
          .toEqual([[300, 400, 0], [600, 500, 90]]);
      } finally {
        count.mockRestore();
      }
    },
  );

  it.each([composeEditablePdf, composeCommittedPdf])(
    'uses the final bookmark serializer count without reparsing (%s)',
    async (compose) => {
      const baseBytes = await createPdf();
      const count = vi.spyOn(PdfEditAdapter, 'countPages');
      try {
        const result = await compose({
          baseBytes,
          annotations: [comment],
          writerElements: [],
          customBookmarks: [{ id: 'sheet-1', title: 'Sheet 1', pageNumber: 1, createdAt: 1 }],
        });
        expect(count).not.toHaveBeenCalled();
        expect(result.pageCount).toBe((await PDFDocument.load(result.bytes)).getPageCount());
        expect(result.pageCount).toBe(1);
      } finally {
        count.mockRestore();
      }
    },
  );

  it('preserves pdf-lib default-page insertion when flattening an empty page tree', async () => {
    const doc = await PDFDocument.create();
    const baseBytes = await doc.save({ addDefaultPage: false });
    const result = await composeCommittedPdf({ baseBytes, annotations: [], writerElements: [] });
    expect(result.pageCount).toBe(1);
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
  });

  it('still parses an unchanged editable input with no serialization pass', async () => {
    const baseBytes = await createPdf();
    const count = vi.spyOn(PdfEditAdapter, 'countPages');
    try {
      const result = await composeEditablePdf({ baseBytes, annotations: [], writerElements: [] });
      expect(count).toHaveBeenCalledExactlyOnceWith(result.bytes);
      expect(result.pageCount).toBe(1);
      expect(result.bytes).toEqual(baseBytes);
    } finally {
      count.mockRestore();
    }
  });
});

describe('independent composition recovery', () => {
  it('retains exact native source bytes when hydration/authorization is unavailable', async () => {
    const original = await composeEditablePdf({ baseBytes: await createPdf(), annotations: [comment], writerElements: [] });
    const copy = await composeEditablePdf({
      baseBytes: original.bytes, annotations: [], writerElements: [], replaceManagedAnnotations: true,
      recoverIndependentStages: true, nativeAuthorizationWarning: 'Native hydration incomplete',
    });
    expect(copy.bytes).toEqual(original.bytes);
    expect(copy.recoveryWarnings?.join(' ')).toContain('Native hydration incomplete');
    expect((await readNativePdfAnnotations(copy.bytes)).annotations).toHaveLength(1);
  });

  it('preserves native annotation when missing deletion authority makes the normal composition fail', async () => {
    const original = await composeEditablePdf({ baseBytes: await createPdf(), annotations: [comment], writerElements: [] });
    const copy = await composeEditablePdf({
      baseBytes: original.bytes, annotations: [], writerElements: [], replaceManagedAnnotations: true,
      recoverIndependentStages: true,
    });
    expect(copy.bytes).toEqual(original.bytes);
    expect(copy.recoveryWarnings?.join(' ')).toContain('Annotations not applied');
    expect((await readNativePdfAnnotations(copy.bytes)).annotations).toHaveLength(1);
  });

  it('retains an unproven imported edit while applying an independent new annotation', async () => {
    const original = await composeEditablePdf({ baseBytes: await createPdf(), annotations: [comment], writerElements: [] });
    const [imported] = (await readNativePdfAnnotations(original.bytes)).annotations;
    const next = { ...comment, id: 'independent-new-comment', data: { ...comment.data, text: 'Independent addition' } };
    const copy = await composeEditablePdf({
      baseBytes: original.bytes, annotations: [
        { ...imported, data: { ...imported.data, text: 'Unproven edit' } }, next,
      ], writerElements: [], replaceManagedAnnotations: true,
      nativeDeletionAuthorization: {
        sourceRevision: original.documentKey, sourcePageIds: ['page-1'], tombstones: [],
      },
      preserveUnsupportedNativeEdits: true, recoverIndependentStages: true,
    });
    const result = (await readNativePdfAnnotations(copy.bytes)).annotations;
    expect(result).toHaveLength(2);
    expect(result.map(item => item.data.text)).toEqual(expect.arrayContaining(['Keep this editable', 'Independent addition']));
    expect(copy.deferredNativeEdits).toEqual(expect.arrayContaining([expect.objectContaining({ annotationId: imported.id })]));
  });

  it('keeps the normal successful path free of recovery warnings', async () => {
    const result = await composeEditablePdf({
      baseBytes: await createPdf(), annotations: [comment], writerElements: [], recoverIndependentStages: true,
    });
    expect(result.recoveryWarnings).toBeUndefined();
    expect(result.committedAnnotationCount).toBe(1);
  });
});

describe('flattened copy recovery', () => {
  it('produces a readable copy with warning even if native authorization is unavailable', async () => {
    const original = await composeEditablePdf({ baseBytes: await createPdf(), annotations: [comment], writerElements: [] });
    const result = await composeCommittedPdf({
      baseBytes: original.bytes, annotations: [], writerElements: [], replaceManagedAnnotations: true,
      recoverIndependentStages: true, nativeAuthorizationWarning: 'Incomplete hydration',
    });
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
    expect(result.recoveryWarnings?.join(' ')).toContain('Incomplete hydration');
    expect((await readNativePdfAnnotations(original.bytes)).annotations).toHaveLength(1);
  });
});

it('recovers independent new annotations without native rewrite authority', async () => {
  const original = await composeEditablePdf({ baseBytes: await createPdf(), annotations: [comment], writerElements: [] });
  const [imported] = (await readNativePdfAnnotations(original.bytes)).annotations;
  const fresh = { ...comment, id: 'new-recovery-note', data: { text: 'New independent note' } };
  const copy = await composeEditablePdf({
    baseBytes: original.bytes, annotations: [
      { ...imported, data: { ...imported.data, text: 'Unverified replacement' } }, fresh,
      { ...comment, data: { text: 'Name collision must not overwrite source' } },
    ], writerElements: [], replaceManagedAnnotations: true,
    recoverIndependentStages: true, nativeAuthorizationWarning: 'Incomplete import',
  });
  const restored = (await readNativePdfAnnotations(copy.bytes)).annotations;
  expect(restored).toHaveLength(2);
  expect(restored.map(a => a.data.text)).toEqual(expect.arrayContaining(['Keep this editable', 'New independent note']));
  expect(copy.recoveryWarnings?.join(' ')).toContain('Incomplete import');
});

it('preserves every compatible sibling in a 100-annotation recovery',async()=>{
  const annotations:PdfAnnotation[]=Array.from({length:100},(_,i)=>({...comment,id:'new-'+i,data:{text:'Independent '+i}}));
  // This is a standalone object with an invalid native-markup orientation;
  // the actual writer rejects it, without preventing later independent objects.
  annotations[1]={...annotations[1],type:'underline',data:{nativeMarkupDraft:{basisRotation:0,turns:99}}};
  const result=await composeEditablePdf({baseBytes:await createPdf(),annotations,writerElements:[],
    recoverIndependentStages:true,nativeAuthorizationWarning:'Source hydration unavailable'});
  const reopened=(await readNativePdfAnnotations(result.bytes)).annotations;
  expect(reopened).toHaveLength(99);
  expect(reopened.map(item=>item.id)).toContain('new-99');
  expect(reopened.map(item=>item.id)).not.toContain('new-1');
  expect(result.annotationRecoveryOutcomes?.filter(item=>item.status==='applied')).toHaveLength(99);
  expect(result.annotationRecoveryOutcomes?.find(item=>item.annotationId==='new-1')?.status).toBe('retained');
});
