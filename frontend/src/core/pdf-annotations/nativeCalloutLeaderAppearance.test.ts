import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as lib from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { FileAdapter } from '@/adapters/file/FileAdapter';
import type { PdfAnnotation } from '@/core/annotations/types';
import type { NativeEditableField } from '@/core/annotations/nativeIntegrity';
import { bytesToLatin1 } from '@/core/pdf-content-stream/lexer';
import { readNativePdfAnnotations } from './nativeAnnotationReader';
import { writeNativePdfAnnotations } from './nativeAnnotationWriter';
import { originalCalloutBody } from './nativeCalloutLeaderAppearance';
import {planAnnotationGroupResizeDetailed,planAnnotationGroupTransform} from '@/core/annotations/geometryTransform';

const name = lib.PDFName.of;

async function richCallout(options: { straight?: boolean; clipLeader?: boolean } = {}) {
  const document = await lib.PDFDocument.create();
  const page = document.addPage([612, 792]);
  const font = await document.embedFont(lib.StandardFonts.CourierBold);
  const leader = options.straight ? [40, 45, 140, 97] : [40, 45, 92, 97, 140, 97];
  const instructions = [
    'q 1 0 0 RG 2 w',
    options.clipLeader ? '10 10 50 50 re W n' : '',
    (options.straight ? '40 45 m 140 97 l S' : '40 45 m 92 97 l 140 97 l S'),
    '46 52 m 40 45 l 43 54 l S Q',
    'q 1 g 1 0 0 RG 140 80 120 40 re B BT /F1 12 Tf 144 99 Td (Original words) Tj ET Q',
  ].join('\n');
  const appearance = document.context.register(document.context.flateStream(instructions, {
    Type: 'XObject', Subtype: 'Form', BBox: [35, 40, 265, 125],
    Matrix: [1, 0, 0, 1, -35, -40], Resources: { Font: { F1: font.ref } },
  }));
  const annotation = document.context.register(document.context.obj({
    Subtype: 'FreeText', Type: 'Annot', NM: lib.PDFString.of('rich-callout'), P: page.ref,
    Rect: [35, 40, 265, 125], RD: [105, 5, 5, 40], CL: leader, LE: 'OpenArrow',
    Contents: lib.PDFString.of('Original words'),
    RC: lib.PDFString.of('<body><p>Original words</p></body>'), DA: lib.PDFString.of('/Cour 12 Tf 0 g'),
    AP: { N: appearance },
  }));
  page.node.set(name('Annots'), document.context.obj([annotation]));
  return document.save();
}

async function nativeRoot(bytes: Uint8Array, page = 1, id = 'rich-callout') {
  const document = await lib.PDFDocument.load(bytes);
  const annotations = document.getPage(page - 1).node.lookup(name('Annots'), lib.PDFArray);
  const dictionary = annotations.asArray().map((ref) => document.context.lookup(ref, lib.PDFDict)).find((entry) =>
    entry.lookupMaybe(name('NM'), lib.PDFString, lib.PDFHexString)?.decodeText() === id,
  )!;
  const form = dictionary.lookup(name('AP'), lib.PDFDict).lookup(name('N'), lib.PDFStream);
  if (!(form instanceof lib.PDFRawStream)) throw new Error('Expected a native vector appearance');
  return { dictionary, form };
}

const values = (dict: lib.PDFDict, key: string) =>
  dict.lookup(name(key), lib.PDFArray).asArray().map((value) => dict.context.lookup(value, lib.PDFNumber).asNumber());

async function write(bytes: Uint8Array, original: PdfAnnotation, edit: PdfAnnotation, fields: NativeEditableField[], annotations = [edit]) {
  return (await writeNativePdfAnnotations(bytes, annotations, {
    replaceManagedAnnotations: true,
    nativeDeletionAuthorization: {
      sourceRevision: await FileAdapter.hashBytes(bytes),
      sourcePageIds: [],
      tombstones: [],
      verifiedEditFields: fields.map((field) => ({
        field, pageNumber: edit.pageNumber, sourceRef: original.data.nativeSourceRef!,
        value: field === 'rect' ? edit.rect : edit.data[field],
      })),
    },
  })).bytes;
}

describe('native callout leader geometry', () => {
  it('scales the complete original rich callout and retains every normal/rollover/down appearance state',async()=>{
    const donor=await lib.PDFDocument.load(await richCallout({clipLeader:true}));
    const root=donor.getPage(0).node.lookup(name('Annots'),lib.PDFArray).lookup(0,lib.PDFDict);
    const ap=root.lookup(name('AP'),lib.PDFDict);
    const normal=ap.get(name('N'))!;
    ap.set(name('R'),donor.context.obj({On:normal,Off:normal}));
    ap.set(name('D'),normal);
    const bytes=await donor.save();
    const [source]=(await readNativePdfAnnotations(bytes)).annotations;
    const patch=planAnnotationGroupTransform([source],{kind:'resize',scaleX:2,scaleY:2})[0].data;
    const edit={...source,...patch} as PdfAnnotation;
    const output=await write(bytes,source,edit,['rect','anchor','knee','leaders','nativeFreeTextGroupAffine']);
    const {dictionary,form}=await nativeRoot(output);
    expect(values(dictionary,'CL')).toEqual([-60,-30,44,74,140,74]);
    expect(values(dictionary,'RD')).toEqual([210,10,10,80]);
    expect(dictionary.lookup(name('RC'),lib.PDFString).decodeText()).toBe('<body><p>Original words</p></body>');
    expect(lib.decodePDFRawStream(form).decode()).toEqual(lib.decodePDFRawStream((await nativeRoot(bytes)).form).decode());
    expect(dictionary.lookup(name('AP'),lib.PDFDict).lookup(name('R'),lib.PDFDict).keys().map(k=>k.decodeText()).sort()).toEqual(['Off','On']);
    const [reopened]=(await readNativePdfAnnotations(output)).annotations;
    expect(reopened.rect).toEqual(edit.rect);
    const turn=planAnnotationGroupTransform([reopened],{kind:'rotate-clockwise'})[0].data;
    const rotated={...reopened,...turn} as PdfAnnotation;
    const rotatedBytes=await write(output,reopened,rotated,['rotation']);
    const turned=(await nativeRoot(rotatedBytes)).dictionary.lookup(name('AP'),lib.PDFDict);
    expect(turned.keys().map(k=>k.decodeText()).sort()).toEqual(['D','N','R']);
    expect(turned.lookup(name('R'),lib.PDFDict).lookup(name('On'),lib.PDFStream)).toBeInstanceOf(lib.PDFStream);
  });
  it('round-trips exact uniform and page-axis scaling of a source-backed quarter-turn rich callout',async()=>{
    const before=await richCallout({clipLeader:true});
    const [original]=(await readNativePdfAnnotations(before)).annotations;
    const turn=planAnnotationGroupTransform([original],{kind:'rotate-clockwise'})[0].data;
    const rotated=await write(before,original,{...original,...turn} as PdfAnnotation,['rotation']);
    for(const [sx,sy] of [[1.227,1.227],[1.31,1.63]]){
      const [source]=(await readNativePdfAnnotations(rotated)).annotations;
      const patch=planAnnotationGroupTransform([source],{kind:'resize',scaleX:sx,scaleY:sy})[0].data;
      const output=await write(rotated,source,{...source,...patch} as PdfAnnotation,['rect','anchor','knee','leaders','nativeFreeTextGroupAffine']);
      const [reopened]=(await readNativePdfAnnotations(output)).annotations;
      expect(reopened.rect.width/source.rect.width).toBeCloseTo(sy,10);
      expect(reopened.rect.height/source.rect.height).toBeCloseTo(sx,10);
      expect(reopened.data.rotation).toBe(90);
      const {dictionary,form}=await nativeRoot(output);
      expect(dictionary.lookup(name('RC'),lib.PDFString).decodeText()).toBe('<body><p>Original words</p></body>');
      const originalForm=form.dict.lookup(name('Resources'),lib.PDFDict).lookup(name('XObject'),lib.PDFDict).lookup(name('OriginalAppearance'),lib.PDFStream);
      if(!(originalForm instanceof lib.PDFRawStream))throw new Error('Expected the original vector Form stream.');
      expect(lib.decodePDFRawStream(originalForm).decode()).toEqual(lib.decodePDFRawStream((await nativeRoot(before)).form).decode());
    }
  });
  it('retains a genuinely imported /Rotate 45 FreeText Form while an independent rectangle scales', async()=>{
    const donor=await lib.PDFDocument.load(await richCallout());
    const dictionary=donor.getPage(0).node.lookup(name('Annots'),lib.PDFArray).lookup(0,lib.PDFDict);
    dictionary.set(name('Rotate'),lib.PDFNumber.of(45));
    const bytes=await donor.save();
    const [native]=(await readNativePdfAnnotations(bytes)).annotations;
    expect(native.data.nativeAppearanceImported).toBe(true);
    expect(native.data.nativeFreeTextSourceRotation).toBeUndefined();
    const box:PdfAnnotation={id:'sibling-square',type:'shape-rect',pageNumber:1,rect:{x:300,y:300,width:57,height:25},data:{},createdAt:1,updatedAt:1};
    const {updates,retainedNativeFreeText}=planAnnotationGroupResizeDetailed([native,box],1.35,1.6);
    expect(retainedNativeFreeText).toEqual([native.id]);
    expect(updates.map(update=>update.id)).toEqual([box.id]);
    const changed={...box,...updates[0].data} as PdfAnnotation;
    const output=await write(bytes,native,native,[],[native,changed]);
    const kept=await nativeRoot(output);
    expect(kept.dictionary.lookup(name('Rotate'),lib.PDFNumber).asNumber()).toBe(45);
    expect(values(kept.dictionary,'Rect')).toEqual(values(dictionary,'Rect'));
    expect(values(kept.dictionary,'CL')).toEqual(values(dictionary,'CL'));
    expect(lib.decodePDFRawStream(kept.form).decode()).toEqual(lib.decodePDFRawStream((await nativeRoot(bytes)).form).decode());
    const reopened=(await readNativePdfAnnotations(output)).annotations.find(item=>item.type==='shape-rect')!;
    expect(reopened.rect.width).toBeCloseTo(changed.rect.width,2);
    expect(reopened.rect.height).toBeCloseTo(changed.rect.height,2);
  });
  it('turns an imported rich callout as one rigid AP, even when individual leader editing is unavailable',async()=>{
    const bytes=await richCallout({clipLeader:true});
    const [original]=(await readNativePdfAnnotations(bytes)).annotations;
    expect(original.data.nativeCalloutLeaderReadOnly).toBe(true);
    expect(original.data.nativeFreeTextSourceRotation).toBe(0);
    const patch=planAnnotationGroupTransform([original],{kind:'rotate-clockwise'})[0].data;
    const edit={...original,...patch} as PdfAnnotation;
    const output=await write(bytes,original,edit,['rotation']);
    const {dictionary,form}=await nativeRoot(output);
    expect(dictionary.lookup(name('RC'),lib.PDFString).decodeText()).toBe('<body><p>Original words</p></body>');
    expect(values(dictionary,'CL')).toEqual([145,260,197,208,197,160]);
    const originalAppearance=form.dict.lookup(name('Resources'),lib.PDFDict).lookup(name('XObject'),lib.PDFDict).lookup(name('OriginalAppearance'),lib.PDFStream);
    expect(originalAppearance).toBeInstanceOf(lib.PDFRawStream);
    expect(lib.decodePDFRawStream(originalAppearance as lib.PDFRawStream).decode()).toEqual(lib.decodePDFRawStream((await nativeRoot(bytes)).form).decode());
    const [reopened]=(await readNativePdfAnnotations(output)).annotations;
    expect(reopened.rect).toEqual(original.rect);
    expect(reopened.data.rotation).toBe(90);
  });
  it('rewrites only the two dragged points, saves outside the old /Rect, and retains original artwork on two successive saves', async () => {
    const bytes = await richCallout();
    const [annotation] = (await readNativePdfAnnotations(bytes)).annotations;
    expect(annotation.data.nativeCalloutLeaderReadOnly).toBe(false);
    const edit = {
      ...annotation,
      data: { ...annotation.data, anchor: { x: 25, y: 760 }, knee: { x: 98, y: 666 } },
    };
    const first = await write(bytes, annotation, edit, ['anchor', 'knee']);
    const { dictionary, form } = await nativeRoot(first);
    expect(values(dictionary, 'CL')).toEqual([25, 32, 98, 126, 140, 97]);
    expect(values(dictionary, 'Rect')[0]).toBeLessThan(25);
    const body = originalCalloutBody(form, lib)!;
    expect(bytesToLatin1(lib.decodePDFRawStream(body.stream).decode())).toContain(
      '140 80 120 40 re B BT /F1 12 Tf 144 99 Td (Original words) Tj ET',
    );
    expect(bytesToLatin1(lib.decodePDFRawStream(body.stream).decode())).not.toContain('40 45 m');
    const [reopened] = (await readNativePdfAnnotations(first)).annotations;
    expect(reopened.rect).toEqual(annotation.rect);
    expect(reopened.data.nativeCalloutLeaderReadOnly).toBe(false);
    const second = await write(first, reopened, {
      ...reopened, data: { ...reopened.data, knee: { x: 105, y: 679 } },
    }, ['knee']);
    const saved = await nativeRoot(second);
    expect(values(saved.dictionary, 'CL')).toEqual([25, 32, 105, 113, 140, 97]);
    expect(originalCalloutBody(saved.form, lib)?.ref.toString()).toBe(body.ref.toString());
    expect(saved.dictionary.lookup(name('RC'), lib.PDFString).decodeText()).toBe('<body><p>Original words</p></body>');
  });

  it('adds a bend to a straight imported leader and retains its original attachment', async () => {
    const bytes = await richCallout({ straight: true });
    const [annotation] = (await readNativePdfAnnotations(bytes)).annotations;
    const output = await write(bytes, annotation, {
      ...annotation, data: { ...annotation.data, knee: { x: 85, y: 703 }, leaderStyle: 'elbow' },
    }, ['knee', 'leaderStyle']);
    expect(values((await nativeRoot(output)).dictionary, 'CL')).toEqual([40, 45, 85, 89, 140, 97]);
  });

  it('edits the leader again after reopening a DocSpace-created callout', async () => {
    const pdf = await lib.PDFDocument.create();
    pdf.addPage([612, 792]);
    const created: PdfAnnotation = {
      id: 'rich-callout', type: 'callout', pageNumber: 1,
      rect: { x: 140, y: 140, width: 120, height: 40 },
      data: {
        text: 'DocSpace callout', anchor: { x: 40, y: 40 }, knee: { x: 90, y: 160 }, leaderStyle: 'elbow', arrowHead: 'open',
      }, createdAt: 1, updatedAt: 1,
    };
    const first = (await writeNativePdfAnnotations(await pdf.save(), [created])).bytes;
    const [reopened] = (await readNativePdfAnnotations(first)).annotations;
    expect(reopened.data.nativeCalloutLeaderReadOnly).toBe(false);
    const edit = { ...reopened, data: { ...reopened.data, anchor: { x: 60, y: 57 } } };
    const second = await write(first, reopened, edit, ['anchor']);
    expect(values((await nativeRoot(second)).dictionary, 'CL')).toEqual([60, 735, 90, 632, 140, 632]);
  });

  it('combines an authorized leader edit, body resize, text and typography in one save', async () => {
    const bytes = await richCallout();
    const [original] = (await readNativePdfAnnotations(bytes)).annotations;
    const edit: PdfAnnotation = { ...original, rect: { ...original.rect, width: original.rect.width+24, height: original.rect.height+8 },
      data: { ...original.data, knee: {x:70,y:694}, text:'Updated destination', fontSize:10,
        nativeInterop:{fidelityClass:'MUTATED_USER_EDIT',reason:'USER_EDITED',richText:true} } };
    const changed = await write(bytes,original,edit,['rect','knee','text','fontSize']);
    const {dictionary,form}=await nativeRoot(changed);
    expect(values(dictionary,'CL').slice(0,4)).toEqual([40,45,70,98]);
    expect(dictionary.lookup(name('Contents'),lib.PDFString,lib.PDFHexString).decodeText()).toBe('Updated destination');
    const rc=dictionary.lookup(name('RC'),lib.PDFString,lib.PDFHexString).decodeText();
    expect(rc).toContain('Updated destination');expect(rc).toContain('font-size:10pt');
    expect(originalCalloutBody(form,lib)?.stream.dict.get(name('PDFHubTextUnderlay'))).toBeDefined();
    const [reopened]= (await readNativePdfAnnotations(changed)).annotations;
    expect(reopened.rect.width).toBeCloseTo(edit.rect.width);
    expect(reopened.rect.height).toBeCloseTo(edit.rect.height);
  });

  it('keeps text editing available after moving an imported leader', async () => {
    const bytes = await richCallout();
    const [original] = (await readNativePdfAnnotations(bytes)).annotations;
    const edit = { ...original, data: { ...original.data, knee: { x: 70, y: 694 } } };
    const moved = await write(bytes, original, edit, ['knee']);
    const [reopened] = (await readNativePdfAnnotations(moved)).annotations;
    const next = {
      ...reopened, data: {
        ...reopened.data, text: 'Edited words',
        nativeInterop: { fidelityClass: 'MUTATED_USER_EDIT' as const, reason: 'USER_EDITED' as const, richText: true },
      },
    };
    const changed = await write(moved, reopened, next, ['text']);
    const { dictionary } = await nativeRoot(changed);
    expect(values(dictionary, 'CL')).toEqual([40, 45, 70, 98, 140, 97]);
    expect(dictionary.lookup(name('RC'), lib.PDFString, lib.PDFHexString).decodeText()).toContain('Edited words');
  });

  it('moves the box attachment with its body while leaving the imported arrow and bend in place', async () => {
    const bytes = await richCallout();
    const [original] = (await readNativePdfAnnotations(bytes)).annotations;
    const movedRect = { ...original.rect, x: original.rect.x + 18, y: original.rect.y - 10 };
    const moved = await write(bytes, original, { ...original, rect: movedRect }, ['rect']);
    const { dictionary, form } = await nativeRoot(moved);
    expect(values(dictionary, 'CL')).toEqual([40, 45, 92, 97, 158, 107]);
    const [reopened] = (await readNativePdfAnnotations(moved)).annotations;
    expect(reopened.rect).toEqual(movedRect);
    const edit = { ...reopened, data: { ...reopened.data, knee: { x: 80, y: 688 } } };
    const second = await nativeRoot(await write(moved, reopened, edit, ['knee']));
    expect(values(second.dictionary, 'CL')).toEqual([40, 45, 80, 104, 158, 107]);
    expect(originalCalloutBody(second.form, lib)?.ref.toString()).toBe(originalCalloutBody(form, lib)?.ref.toString());
  });

  it('resizes the body in both axes while preserving the leader, rich text, and reusable vector artwork', async () => {
    let bytes = await richCallout();
    let bodyArtwork: string | undefined;
    for (let step = 1; step <= 5; step += 1) {
      const [source] = (await readNativePdfAnnotations(bytes)).annotations;
      const rect = { ...source.rect, width: 120 + step * 12, height: 40 + step * 4 };
      bytes = await write(bytes, source, { ...source, rect }, ['rect']);
      const { dictionary, form } = await nativeRoot(bytes);
      const [reopened] = (await readNativePdfAnnotations(bytes)).annotations;
      expect(reopened.data.nativeCalloutLeaderReadOnly).toBe(false);
      expect(reopened.rect.width).toBeCloseTo(rect.width);
      expect(reopened.rect.height).toBeCloseTo(rect.height);
      expect(values(dictionary, 'CL').slice(0, 5)).toEqual([40, 45, 92, 97, 140]);
      expect(values(dictionary, 'CL')[5]).toBeCloseTo(120 - 23 * rect.height / 40);
      expect(dictionary.lookup(name('RC'), lib.PDFString).decodeText()).toBe('<body><p>Original words</p></body>');
      const body = originalCalloutBody(form, lib)!.stream;
      expect(body.dict.lookup(name('PDFHubTextFitScale'), lib.PDFNumber).asNumber()).toBe(1);
      const artwork = body.dict.get(name('PDFHubTextUnderlay'))?.toString();
      expect(artwork).toBeDefined();
      if (step === 1) bodyArtwork = artwork;
      expect(artwork).toBe(bodyArtwork);
    }
  });

  it('keeps a clipped custom leader protected and preserves it on a no-op save', async () => {
    const bytes = await richCallout({ clipLeader: true });
    const [annotation] = (await readNativePdfAnnotations(bytes)).annotations;
    expect(annotation.data.nativeCalloutLeaderReadOnly).toBe(true);
    const output = await write(bytes, annotation, annotation, []);
    const original = await nativeRoot(bytes);
    const saved = await nativeRoot(output);
    expect(lib.decodePDFRawStream(saved.form).decode()).toEqual(lib.decodePDFRawStream(original.form).decode());
    await expect(write(bytes, annotation, {
      ...annotation, data: { ...annotation.data, anchor: { x: 28, y: 760 } },
    }, ['anchor'])).rejects.toThrow('original leader could not be isolated');
  });

  it('moves an existing callout in the repository sample without replacing its imported type or text', async () => {
    const bytes = new Uint8Array(readFileSync(resolve('../Markup for SYS-008A.pdf')));
    const { annotations } = await readNativePdfAnnotations(bytes);
    const annotation = annotations.find((item) => item.type === 'callout' && item.data.knee && item.data.nativeSourceRef)!;
    expect(annotation.data.nativeCalloutLeaderReadOnly).toBe(false);
    const edit = {
      ...annotation, data: {
        ...annotation.data,
        knee: { x: annotation.data.knee!.x + 14, y: annotation.data.knee!.y + 9 },
      },
    };
    const output = await write(bytes, annotation, edit, ['knee'], annotations.map((item) => item === annotation ? edit : item));
    const { dictionary } = await nativeRoot(output, annotation.pageNumber, annotation.id);
    const reopened = (await readNativePdfAnnotations(output)).annotations.find((item) => item.id === annotation.id)!;
    expect(dictionary.lookup(name('Subtype'), lib.PDFName).decodeText()).toBe('FreeText');
    expect(reopened.data.text).toBe(annotation.data.text);
    expect(reopened.data.anchor).toEqual(annotation.data.anchor);
    expect(reopened.data.knee?.x).toBeCloseTo(edit.data.knee.x, 6);
    expect(reopened.data.knee?.y).toBeCloseTo(edit.data.knee.y, 6);
    const resized = { ...reopened, rect: { ...reopened.rect, width: reopened.rect.width + 30, height: reopened.rect.height + 12 } };
    const reopenedModel = (await readNativePdfAnnotations(output)).annotations;
    const written = await write(output, reopened, resized, ['rect'], reopenedModel.map((item) => item.id === resized.id ? resized : item));
    const imported = (await readNativePdfAnnotations(written)).annotations.find((item) => item.id === resized.id)!;
    expect(imported.rect.width).toBeCloseTo(resized.rect.width, 4);
    expect(imported.rect.height).toBeCloseTo(resized.rect.height, 4);
    expect(imported.data.text).toBe(annotation.data.text);
  });
});
