import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import { readNativePdfAnnotations } from './nativeAnnotationReader';
import { writeNativePdfAnnotations } from './nativeAnnotationWriter';

async function richSource(
  type: 'textbox' | 'callout' = 'callout',
  { includeIntent = true, leaderTipX = 60 } = {},
) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = pdf.context.register(pdf.context.obj({
    Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica',
  }));
  const form = pdf.context.register(pdf.context.flateStream(
    'q 0 0.7 0 rg 0 0 150 40 re f Q q BT /F1 9 Tf 4 4 Td (Imported rich callout) Tj ET Q',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 150, 40],
      Resources: { Font: { F1: font } } },
  ));
  const annot = pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'FreeText',
    NM: PDFString.of('imported-rich-callout'), P: page.ref,
    Rect: [60, 520, 210, 560],
    ...(type === 'callout' ? { RD: [30, 0, 0, 0], CL: [leaderTipX, 540, 90, 540] } : {}),
    ...(type === 'callout' && includeIntent ? { IT: 'FreeTextCallout' } : {}),
    Contents: PDFString.of('Imported rich callout'),
    RC: PDFString.of('<body><p>Imported rich callout</p></body>'),
    C: [1, 1, 1], DA: PDFString.of('/Helv 14 Tf 1 0 0 rg'), AP: { N: form },
  }));
  page.node.set(PDFName.of('Annots'), pdf.context.obj([annot]));
  return pdf.save();
}

async function edited(bytes?: Uint8Array) {
  bytes ??= await richSource();
  const source = (await readNativePdfAnnotations(bytes)).annotations[0];
  const revision = await FileAdapter.hashBytes(bytes);
  const edit = {
    ...source,
    data: {
      ...source.data,
      text: 'Updated native callout',
      nativeInterop: {
        ...source.data.nativeInterop!,
        fidelityClass: 'MUTATED_USER_EDIT' as const,
        reason: 'USER_EDITED' as const,
      },
      nativeEditProvenance: {
        sourceRevision: revision,
        sourceRef: source.data.nativeSourceRef!,
        commandId: 'user-text-edit',
        fields: ['text' as const],
      },
    },
  };
  return { bytes, source, edit };
}

describe('native imported rich text source-only editing', () => {
  it('preserves the source appearance of a callout identified by its leader alone', async () => {
    const bytes = await richSource('callout', { includeIntent: false });
    const annotations = (await readNativePdfAnnotations(bytes)).annotations;
    expect(annotations[0].type).toBe('callout');
    const output = await writeNativePdfAnnotations(bytes, annotations, {
      replaceManagedAnnotations: true,
      nativeDeletionAuthorization: {
        sourceRevision: await FileAdapter.hashBytes(bytes),
        sourcePageIds: ['page-1'],
        tombstones: [],
      },
    });

    const original = await PDFDocument.load(bytes);
    const saved = await PDFDocument.load(output.bytes);
    const source = original.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    const root = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    expect(root.has(PDFName.of('IT'))).toBe(false);
    for (const key of ['Rect', 'RD', 'CL', 'C', 'IC', 'DA', 'Contents', 'RC', 'AP', 'PDFHubLeaders']) {
      expect(root.get(PDFName.of(key))?.toString()).toBe(source.get(PDFName.of(key))?.toString());
    }
  });

  it('saves a new callout alongside recovered markup with stale shelf and leader data', async () => {
    const bytes = await richSource('callout', { includeIntent: false });
    const [source] = (await readNativePdfAnnotations(bytes)).annotations;
    const recovered = {
      ...source,
      data: {
        ...source.data,
        shelfStyle: 'midpoint' as const,
        shelfLength: 64,
        leaders: [{ id: 'stale', anchor: { x: 8, y: 9 } }],
      },
    };
    const created = {
      ...source, id: 'new-callout', rect: { x: 112, y: 90, width: 120, height: 45 },
      data: { text: 'New callout', anchor: { x: 40, y: 140 }, shelfLength: 12 },
    };
    const output = await writeNativePdfAnnotations(bytes, [recovered, created], {
      replaceManagedAnnotations: true,
      nativeDeletionAuthorization: {
        sourceRevision: await FileAdapter.hashBytes(bytes), sourcePageIds: ['page-1'], tombstones: [],
      },
    });
    const original = await PDFDocument.load(bytes);
    const saved = await PDFDocument.load(output.bytes);
    const root = original.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    const annots = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    expect(annots.size()).toBe(2);
    const restored = annots.lookup(0, PDFDict);
    for (const field of ['Rect', 'RD', 'CL', 'RC', 'AP', 'IT', 'PDFHubShelfLength', 'PDFHubLeaders']) {
      expect(restored.get(PDFName.of(field))?.toString()).toBe(root.get(PDFName.of(field))?.toString());
    }
    const [reopened, newCallout] = (await readNativePdfAnnotations(output.bytes)).annotations;
    expect(reopened.data.leaders).toEqual(source.data.leaders);
    expect(reopened.data.shelfLength).toBeUndefined();
    expect(newCallout.data.text).toBe('New callout');
  });

  it('saves an authorized width-only resize of a rich callout with a body-only appearance', async () => {
    const bytes = await richSource();
    const [source] = (await readNativePdfAnnotations(bytes)).annotations;
    expect(source.data.nativeCalloutResizeReadOnly).toBeUndefined();
    const resized = { ...source, rect: { ...source.rect, width: source.rect.width + 12 } };
    const authorization = {
      sourceRevision: await FileAdapter.hashBytes(bytes), sourcePageIds: ['page-1'], tombstones: [],
    };
    await expect(writeNativePdfAnnotations(bytes, [resized], {
      replaceManagedAnnotations: true, nativeDeletionAuthorization: authorization,
    })).rejects.toThrow(/without issued user history for: rect/);
    const output = await writeNativePdfAnnotations(bytes, [resized], {
      replaceManagedAnnotations: true,
      nativeDeletionAuthorization: {
        ...authorization,
        verifiedEditFields: [{ pageNumber: 1, sourceRef: source.data.nativeSourceRef!, field: 'rect', value: resized.rect }],
      },
    });
    const [reopened] = (await readNativePdfAnnotations(output.bytes)).annotations;
    expect(reopened.rect).toEqual(resized.rect);
    expect(reopened.data.text).toBe(source.data.text);
    expect(reopened.data.anchor).toEqual(source.data.anchor);
    expect(reopened.data.nativeCalloutAttachment).toEqual(source.data.nativeCalloutAttachment);
    expect(reopened.data.nativeCalloutResizeReadOnly).toBeUndefined();
  });

  it.each(['textbox', 'callout'] as const)('preserves the original appearance of an untouched rich %s with inferred display colors', async (type) => {
    const bytes = await richSource(type);
    const annotations = (await readNativePdfAnnotations(bytes)).annotations;
    expect(annotations[0].type).toBe(type);
    expect(annotations[0].data).toMatchObject({ borderColor: '#ff0000', backgroundColor: '#ffffff' });

    const output = await writeNativePdfAnnotations(bytes, annotations, {
      replaceManagedAnnotations: true,
      nativeDeletionAuthorization: {
        sourceRevision: await FileAdapter.hashBytes(bytes),
        sourcePageIds: ['page-1'],
        tombstones: [],
      },
    });
    const original = await PDFDocument.load(bytes);
    const saved = await PDFDocument.load(output.bytes);
    const source = original.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    const root = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    for (const key of ['C', 'IC', 'Rect', 'RD', 'CL', 'DA', 'Contents', 'RC', 'AP']) {
      expect(root.get(PDFName.of(key))?.toString()).toBe(source.get(PDFName.of(key))?.toString());
    }
  });

  it('rebuilds native /AP using unchanged /Rect, /RD and /CL without treating defaults as style edits', async () => {
    const { bytes, edit } = await edited();
    const output = await writeNativePdfAnnotations(bytes, [edit], {
      replaceManagedAnnotations: true,
    });
    const saved = await PDFDocument.load(output.bytes);
    const annots = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    const dict = annots.lookup(0, PDFDict);
    expect(dict.lookupMaybe(PDFName.of('Contents'), PDFString, PDFHexString)?.decodeText())
      .toBe('Updated native callout');
    expect(dict.lookupMaybe(PDFName.of('RC'), PDFString, PDFHexString)?.decodeText())
      .toContain('Updated native callout');
    expect(dict.lookupMaybe(PDFName.of('AP'), PDFDict)?.get(PDFName.of('N')))
      .toBeDefined();
    const original = await PDFDocument.load(bytes);
    const source = original.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray)
      .lookup(0, PDFDict);
    for (const key of ['Rect', 'RD', 'CL', 'DA', 'IT', 'C', 'IC']) {
      expect(dict.get(PDFName.of(key))?.toString()).toBe(source.get(PDFName.of(key))?.toString());
    }
  });

  it('recovers text-only rich FreeText despite stale cache-only layout defaults', async () => {
    const { bytes, source, edit } = await edited();
    // A cached app-only layout default is not an authorized PDF style edit.
    const recovered = {
      ...edit,
      data: {
        ...edit.data,
        lineHeight: (source.data.lineHeight ?? 1.2) + 0.2,
        autoSize: source.data.autoSize === false,
      },
    };
    const output = await writeNativePdfAnnotations(bytes, [recovered], {
      replaceManagedAnnotations: true,
    });
    const saved = await PDFDocument.load(output.bytes);
    const root = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    const original = await PDFDocument.load(bytes);
    const originalRoot = original.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    for (const key of ['Rect', 'RD', 'CL', 'DA', 'IT']) {
      expect(root.get(PDFName.of(key))?.toString())
        .toBe(originalRoot.get(PDFName.of(key))?.toString());
    }
    expect(root.lookupMaybe(PDFName.of('Contents'), PDFString, PDFHexString)?.decodeText())
      .toBe('Updated native callout');
    expect(root.lookupMaybe(PDFName.of('AP'), PDFDict)?.get(PDFName.of('N'))).toBeDefined();
  });

  it('accepts a text edit with older geometry and color changes reverted to the source values', async () => {
    const { bytes, edit } = await edited(await richSource('callout', { includeIntent: false }));
    const output = await writeNativePdfAnnotations(bytes, [{
      ...edit,
      data: { ...edit.data, nativeEditProvenance: {
        ...edit.data.nativeEditProvenance,
        fields: ['rect', 'backgroundColor', 'text'],
      } },
    }], { replaceManagedAnnotations: true });
    const saved = await PDFDocument.load(output.bytes);
    const root = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    expect(root.has(PDFName.of('IT'))).toBe(false);
    expect(root.lookup(PDFName.of('Contents'), PDFHexString).decodeText()).toBe('Updated native callout');
  });

  it('uses verified history without a cache claim and preserves the original leader bounds', async () => {
    const { bytes, edit } = await edited(await richSource('callout', { includeIntent: false, leaderTipX: 58 }));
    const recovered = { ...edit, data: { ...edit.data, nativeEditProvenance: undefined } };
    const { sourceRef, sourceRevision } = edit.data.nativeEditProvenance;
    const authorization = { sourceRevision, sourcePageIds: ['page-1'], tombstones: [] };
    await expect(writeNativePdfAnnotations(bytes, [recovered], {
      replaceManagedAnnotations: true,
      nativeDeletionAuthorization: authorization,
    })).rejects.toThrow(/without issued user history for: text/);

    const output = await writeNativePdfAnnotations(bytes, [recovered], {
      replaceManagedAnnotations: true,
      nativeDeletionAuthorization: {
        ...authorization,
        verifiedEditFields: [{ sourceRef, pageNumber: 1, field: 'text', value: recovered.data.text }],
      },
    });
    const original = await PDFDocument.load(bytes);
    const saved = await PDFDocument.load(output.bytes);
    const source = original.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    const root = saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    for (const key of ['Rect', 'RD', 'CL', 'IT']) {
      expect(root.get(PDFName.of(key))?.toString()).toBe(source.get(PDFName.of(key))?.toString());
    }
    expect(root.lookup(PDFName.of('RC'), PDFHexString).decodeText()).toContain('Updated native callout');
    expect(root.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N'))?.toString())
      .not.toBe(source.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N'))?.toString());
  });

  it('moves a same-size rich textbox while changing its own text and typography', async () => {
    const { bytes, source, edit } = await edited(await richSource('textbox'));
    const moved = { ...edit, rect: { ...edit.rect, x: edit.rect.x + 12 }, data: { ...edit.data, fontSize: 11 } };
    const sourceRef = source.data.nativeSourceRef!;
    const result = await writeNativePdfAnnotations(bytes, [moved], {
      replaceManagedAnnotations: true, nativeDeletionAuthorization: {
        sourceRevision: await FileAdapter.hashBytes(bytes), sourcePageIds: ['p1'], tombstones: [],
        verifiedEditFields: [
          {pageNumber:1,sourceRef,field:'rect',value:moved.rect},
          {pageNumber:1,sourceRef,field:'text',value:moved.data.text},
          {pageNumber:1,sourceRef,field:'fontSize',value:11},
        ],
      },
    });
    const reopened = (await readNativePdfAnnotations(result.bytes)).annotations[0];
    expect(reopened.rect).toEqual(moved.rect);
    expect(reopened.data.text).toBe(moved.data.text);
    expect(reopened.data.fontSize).toBe(11);
    const doc = await PDFDocument.load(result.bytes);
    const root = doc.getPage(0).node.lookup(PDFName.of('Annots'),PDFArray).lookup(0,PDFDict);
    const rich = root.get(PDFName.of('RC')) as PDFString | PDFHexString;
    expect(rich.decodeText()).toContain('font-size:11pt');
    expect(root.lookup(PDFName.of('AP'),PDFDict).get(PDFName.of('N'))).toBeTruthy();
  });

  it('rejects simultaneous geometry and rich-text edits without silently stretching source artwork', async () => {
    const { bytes, edit } = await edited();
    const moved = {
      ...edit,
      rect: { ...edit.rect, x: edit.rect.x + 12 },
      data: {
        ...edit.data,
        nativeEditProvenance: {
          ...edit.data.nativeEditProvenance,
          fields: ['text' as const, 'rect' as const],
        },
      },
    };
    await expect(writeNativePdfAnnotations(bytes, [moved], {
      replaceManagedAnnotations: true,
    })).rejects.toThrow(/geometry or style changed together with the rich text/);
  });

  it('still rejects a simultaneous rich-text and fill-color change', async () => {
    const { bytes, edit } = await edited();
    const backgroundColor = 'transparent';
    const changed = {
      ...edit,
      data: {
        ...edit.data,
        backgroundColor,
        nativeEditProvenance: {
          ...edit.data.nativeEditProvenance,
          fields: ['text' as const, 'backgroundColor' as const],
        },
      },
    };
    const { sourceRef, sourceRevision } = edit.data.nativeEditProvenance;
    await expect(writeNativePdfAnnotations(bytes, [changed], {
      replaceManagedAnnotations: true,
      nativeDeletionAuthorization: {
        sourceRevision,
        sourcePageIds: ['page-1'],
        tombstones: [],
        verifiedEditFields: [
          { sourceRef, pageNumber: 1, field: 'text', value: edit.data.text },
          { sourceRef, pageNumber: 1, field: 'backgroundColor', value: backgroundColor },
        ],
      },
    })).rejects.toThrow(/geometry or style changed together with the rich text/);
  });
});
