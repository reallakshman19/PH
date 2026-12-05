import { describe, expect, it } from 'vitest';
import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream, PDFString,
  decodePDFRawStream, rgb, degrees,
} from 'pdf-lib';
import { flattenNativePdfAnnotations, flattenNativePdfAnnotationsWithPageCount, noRotateCompensation } from './flattenNativePdfAnnotations';
import { readNativePdfAnnotations } from './nativeAnnotationReader';
import { writeNativePdfAnnotations } from './nativeAnnotationWriter';

async function nativeFixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 400]);
  // Existing drawing vectors must not be rasterized or erased by export.
  page.drawRectangle({ x: 20, y: 50, width: 180, height: 70, color: rgb(1, 0, 0) });

  const stampAp = pdf.context.register(pdf.context.flateStream(
    'q 0 0.8 0 rg 0 0 80 30 re f Q',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 80, 30], Resources: {} },
  ));
  const textAp = pdf.context.register(pdf.context.flateStream(
    'q BT /F1 12 Tf 0 0 Td (Original) Tj ET Q',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 150, 50], Resources: {} },
  ));

  const stamp = pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Stamp', P: page.ref,
    Rect: [20, 180, 100, 210], NM: PDFString.of('imported-stamp'),
    AP: { N: stampAp },
  }));
  const richText = pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'FreeText', IT: 'FreeTextCallout', P: page.ref,
    Rect: [100, 250, 250, 300], NM: PDFString.of('imported-freetext'),
    Contents: PDFString.of('Original'),
    RC: PDFString.of('<body><span style="color:#f00">Original</span></body>'),
    AP: { N: textAp },
  }));
  const popup = pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Popup', Parent: richText, P: page.ref,
    Rect: [100, 300, 230, 360],
  }));
  page.node.set(PDFName.of('Annots'), pdf.context.obj([stamp, richText, popup]));
  return pdf.save();
}

describe('native /AP vector flattened export', () => {
  it('best-effort export preserves an unsupported native review family and flattens unrelated art',async()=>{
    const doc=await PDFDocument.create(),page=doc.addPage([300,400]),k=PDFName.of;
    const form=doc.context.register(doc.context.flateStream('q 0 0 1 rg 0 0 20 20 re f Q',{Type:'XObject',Subtype:'Form',BBox:[0,0,20,20],Resources:{}}));
    const root=doc.context.obj({Type:'Annot',Subtype:'Stamp',NM:PDFString.of('unresolved'),Rect:[20,20,60,50]});
    const rootRef=doc.context.register(root);
    const reply=doc.context.register(doc.context.obj({Type:'Annot',Subtype:'Text',NM:PDFString.of('reply'),Rect:[20,20,40,40],IRT:rootRef,AP:{N:form}}));
    const popup=doc.context.register(doc.context.obj({Type:'Annot',Subtype:'Popup',Rect:[70,20,140,80],Parent:rootRef}));
    root.set(k('Popup'),popup);
    const supported=doc.context.register(doc.context.obj({Type:'Annot',Subtype:'Square',Rect:[140,20,160,40],AP:{N:form}}));
    page.node.set(k('Annots'),doc.context.obj([reply,popup,supported,rootRef]));
    const input=await doc.save();
    await expect(flattenNativePdfAnnotations(input)).rejects.toThrow(/missing normal/);
    const result=await flattenNativePdfAnnotationsWithPageCount(input,undefined,{preserveUnsupportedAnnotations:true});
    expect(result.retainedAnnotations).toEqual([{pageNumber:1,annotationId:'unresolved',subtype:'Stamp',reason:expect.stringContaining('missing normal /AP')}]);
    const saved=await PDFDocument.load(result.bytes),entries=saved.getPage(0).node.Annots()!;
    expect(entries.asArray().map(ref=>ref.toString())).toEqual([reply,popup,rootRef].map(ref=>ref.toString()));
    expect(saved.getPage(0).node.Resources()!.lookup(k('XObject'),PDFDict).keys()).toHaveLength(1);
    expect((await PDFDocument.load(input)).getPage(0).node.Annots()?.size()).toBe(4);
    const redact=doc.context.register(doc.context.obj({Type:'Annot',Subtype:'Redact',Rect:[180,20,220,50]}));
    page.node.Annots()!.push(redact);
    await expect(flattenNativePdfAnnotationsWithPageCount(await doc.save(),undefined,{preserveUnsupportedAnnotations:true})).rejects.toThrow(/secure content removal/);
  });

  it('retains a NoRotate annotation family when unsupported page rotation prevents its paint', async () => {
    const doc=await PDFDocument.create(),page=doc.addPage([300,400]),k=PDFName.of;
    // Keep a genuine normal Form while exercising an unsupported rotation from an imported page.
    page.node.set(k('Rotate'),doc.context.obj(45));
    const normal=doc.context.register(doc.context.flateStream('q 0 0 1 rg 0 0 20 20 re f Q',
      {Type:'XObject',Subtype:'Form',BBox:[0,0,20,20],Resources:{}}));
    const root=doc.context.obj({Type:'Annot',Subtype:'Stamp',NM:PDFString.of('unsupported-placement'),
      Rect:[20,20,60,50],F:16,AP:{N:normal}});
    const rootRef=doc.context.register(root);
    const reply=doc.context.register(doc.context.obj({Type:'Annot',Subtype:'Text',Rect:[20,20,40,40],
      IRT:rootRef,AP:{N:normal}}));
    const supported=doc.context.register(doc.context.obj({Type:'Annot',Subtype:'Square',Rect:[140,20,160,40],AP:{N:normal}}));
    page.node.set(k('Annots'),doc.context.obj([reply,supported,rootRef]));
    const input=await doc.save();
    await expect(flattenNativePdfAnnotations(input)).rejects.toThrow(/NoRotate/);
    const best=await flattenNativePdfAnnotationsWithPageCount(input,undefined,{preserveUnsupportedAnnotations:true});
    expect(best.retainedAnnotations).toMatchObject([{annotationId:'unsupported-placement',subtype:'Stamp',reason:expect.stringContaining('NoRotate')}]);
    const saved=await PDFDocument.load(best.bytes),outPage=saved.getPage(0);
    expect(outPage.node.Annots()!.asArray().map(ref=>ref.toString())).toEqual([reply,rootRef].map(ref=>ref.toString()));
    expect(outPage.node.Resources()!.lookup(k('XObject'),PDFDict).keys()).toHaveLength(1);
  });

  it.each(['Underline','StrikeOut','Squiggly'])('does not unconditionally paint a layer-controlled %s without an appearance',async subtype=>{
    const doc=await PDFDocument.create(),page=doc.addPage([300,400]),k=PDFName.of;
    const layer=doc.context.register(doc.context.obj({Type:'OCG',Name:PDFString.of('Review layer')}));
    const annotation=doc.context.register(doc.context.obj({Type:'Annot',Subtype:subtype,NM:PDFString.of('layer-review'),
      Rect:[20,80,180,100],QuadPoints:[20,100,180,100,20,80,180,80],C:[1,0,0],OC:layer}));
    page.node.set(k('Annots'),doc.context.obj([annotation]));
    const input=await doc.save();
    await expect(flattenNativePdfAnnotations(input)).rejects.toThrow(/optional content \/OC/);
    const best=await flattenNativePdfAnnotationsWithPageCount(input,undefined,{preserveUnsupportedAnnotations:true});
    expect(best.retainedAnnotations).toMatchObject([{annotationId:'layer-review',subtype}]);
    const saved=await PDFDocument.load(best.bytes),out=saved.getPage(0).node.Annots();
    expect(out?.size()).toBe(1);
    expect(out?.lookup(0,PDFDict).get(k('OC'))?.toString()).toBe(layer.toString());
    expect(out?.lookup(0,PDFDict).has(k('AP'))).toBe(false);
  });

  it('reconstructs missing plain FreeText and directional text markup with existing renderers', async () => {
    const doc=await PDFDocument.create(),page=doc.addPage([300,400]);
    const entries=[
      {Type:'Annot',Subtype:'FreeText',Rect:[20,20,180,65],Contents:PDFString.of('Native note'),DA:PDFString.of('/Helv 10 Tf 0 g')},
      {Type:'Annot',Subtype:'Underline',Rect:[20,80,180,100],QuadPoints:[20,100,180,100,20,80,180,80],C:[1,0,0]},
      {Type:'Annot',Subtype:'StrikeOut',Rect:[20,110,180,130],QuadPoints:[20,130,180,130,20,110,180,110],C:[0,0,1]},
      {Type:'Annot',Subtype:'Squiggly',Rect:[20,140,180,160],QuadPoints:[20,160,180,160,20,140,180,140],C:[0,1,0]},
    ].map(item=>doc.context.register(doc.context.obj(item)));
    page.node.set(PDFName.of('Annots'),doc.context.obj(entries));
    const flat=await PDFDocument.load(await flattenNativePdfAnnotations(await doc.save()));
    expect(flat.getPage(0).node.Annots()).toBeUndefined();
    expect(flat.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'),PDFDict).keys()).toHaveLength(4);
  });
  it('reconstructs native Line, Circle and Highlight with absent appearance streams', async () => {
    const doc=await PDFDocument.create(),page=doc.addPage([300,400]);
    const refs=[
      {Type:'Annot',Subtype:'Line',Rect:[10,20,110,50],L:[10,20,110,50],C:[0,0,1],BS:{W:2,S:'D',D:[3,2]},LE:['None','OpenArrow']},
      {Type:'Annot',Subtype:'Circle',Rect:[40,80,130,140],C:[1,0,0],IC:[0,1,0],BS:{W:2,S:'S'}},
      {Type:'Annot',Subtype:'Highlight',Rect:[30,160,150,180],QuadPoints:[30,180,150,180,30,160,150,160],C:[1,1,0],CA:0.5},
    ].map(row=>doc.context.register(doc.context.obj(row)));
    page.node.set(PDFName.of('Annots'),doc.context.obj(refs));
    const bytes=await doc.save(),out=await PDFDocument.load(await flattenNativePdfAnnotations(bytes));
    expect(out.getPage(0).node.Annots()).toBeUndefined();
    const forms=out.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'),PDFDict);
    const paints=forms.keys().map(key=>new TextDecoder().decode(decodePDFRawStream(forms.lookup(key,PDFStream) as PDFRawStream).decode()));
    expect(paints).toHaveLength(3);
    expect(paints.some(p=>p.includes('0 0 1 RG')&&p.includes('[3 2] 0 d'))).toBe(true);
    expect(paints.some(p=>p.includes('0 1 0 rg')&&p.split(' c').length===5)).toBe(true);
    expect(paints.some(p=>p.includes('/HighlightBlend gs')&&p.includes('1 1 0 rg'))).toBe(true);
    expect((await PDFDocument.load(bytes)).getPage(0).node.Annots()?.size()).toBe(3);
  });

  it.each(['line', 'perimeter-takeoff'] as const)('flattens an app-created multi-vertex %s', async (type) => {
    const source = await PDFDocument.create();
    source.addPage([300, 400]);
    const saved = await writeNativePdfAnnotations(await source.save(), [{
      id: 'app-polyline',
      type,
      pageNumber: 1,
      rect: { x: 40, y: 100, width: 200, height: 100 },
      data: {
        coordinateSpace: 'page',
        points: [40, 100, 120, 200, 240, 100],
        borderColor: '#ff0000',
        borderStyle: 'dashed',
        borderWidth: 3,
      },
      createdAt: 0,
      updatedAt: 0,
    }]);
    const output = await PDFDocument.load(await flattenNativePdfAnnotations(saved.bytes));
    const page = output.getPage(0);
    expect(page.node.has(PDFName.of('Annots'))).toBe(false);
    const forms = page.node.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('XObject'), PDFDict);
    expect(forms.keys()).toHaveLength(1);
    const form = forms.lookup(forms.keys()[0], PDFStream) as PDFRawStream;
    const commands = new TextDecoder().decode(decodePDFRawStream(form).decode());
    expect(commands).toContain('1 0 0 RG\n3 w');
    expect(commands).toContain('[3 2] 0 d');
    expect(commands).toContain('40 300 m\n120 200 l\n240 300 l\nS');
  });

  it('reconstructs a visible Square and does not invent artwork for a borderless review hotspot', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    const visible = doc.context.register(doc.context.obj({
      Type: 'Annot', Subtype: 'Square', Rect: [20, 100, 120, 160],
      C: [1, 0, 0], IC: [0, 0, 1], CA: 0.6,
      BS: { S: 'D', W: 4, D: [6, 4] }, RD: [3, 5, 7, 9],
    }));
    const hotspot = doc.context.register(doc.context.obj({
      Type: 'Annot', Subtype: 'Square', Rect: [160, 160, 220, 220], Border: [0, 0, 0],
      OC: { Type: 'OCG', Name: PDFString.of('Review') }, Contents: PDFString.of('Viewer popup only'),
    }));
    page.node.set(PDFName.of('Annots'), doc.context.obj([visible, hotspot]));
    const source = await doc.save();
    const output = await PDFDocument.load(await flattenNativePdfAnnotations(source));
    expect(output.getPage(0).node.has(PDFName.of('Annots'))).toBe(false);
    const forms = output.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    expect(forms.keys()).toHaveLength(1);
    const form = forms.lookup(forms.keys()[0], PDFStream) as PDFRawStream;
    const commands = new TextDecoder().decode(decodePDFRawStream(form).decode());
    expect(commands).toContain('1 0 0 RG\n4 w');
    expect(commands).toContain('[6 4] 0 d\n0 0 1 rg\n25 111 86 42 re\nB');
    expect((await PDFDocument.load(source)).getPage(0).node.Annots()?.size()).toBe(2);
  });

  it('keeps the original Square appearance even when its native style cannot be reconstructed', async () => {
    const doc = await PDFDocument.load(await nativeFixture());
    const mark = doc.getPage(0).node.Annots()!.lookup(0, PDFDict);
    mark.set(PDFName.of('Subtype'), PDFName.of('Square'));
    mark.set(PDFName.of('BE'), doc.context.obj({ S: 'C', I: 1 }));
    const output = await PDFDocument.load(await flattenNativePdfAnnotations(await doc.save()));
    const forms = output.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    const form = forms.lookup(forms.keys()[0], PDFStream) as PDFRawStream;
    expect(new TextDecoder().decode(decodePDFRawStream(form).decode())).toBe('q 0 0.8 0 rg 0 0 80 30 re f Q');
  });

  it.each([
    ['cloudy', { BE: { S: 'C', I: 1 } }, 'unsupported /BE border effect'],
    ['layered', { OC: { Type: 'OCG' } }, 'optional content /OC'],
    ['malformed inset', { RD: [200, 0, 0, 0] }, 'invalid /Rect or /RD'],
  ] as const)('refuses to guess a %s Square appearance', async (_label, props, reason) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const mark = doc.context.register(doc.context.obj({
      Type: 'Annot', Subtype: 'Square', Rect: [40, 100, 130, 200], C: [1, 0, 0], ...props,
    }));
    page.node.set(PDFName.of('Annots'), doc.context.obj([mark]));
    await expect(flattenNativePdfAnnotations(await doc.save()))
      .rejects.toThrow('Cannot flatten native Square annotation on page 1: ' + (
        reason === 'optional content /OC' ? 'cannot reconstruct visible artwork with ' + reason : reason));
  });

  it('uses an existing PolyLine appearance before inspecting its path fields', async () => {
    const source = await PDFDocument.load(await nativeFixture());
    const page = source.getPage(0);
    const polyline = page.node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    polyline.set(PDFName.of('Subtype'), PDFName.of('PolyLine'));
    const output = await PDFDocument.load(await flattenNativePdfAnnotations(await source.save()));
    const forms = output.getPage(0).node.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('XObject'), PDFDict);
    const decoded = forms.keys().map((name) =>
      new TextDecoder().decode(decodePDFRawStream(forms.lookup(name, PDFStream) as PDFRawStream).decode()),
    );
    expect(decoded).toContain('q 0 0.8 0 rg 0 0 80 30 re f Q');
  });

  it('reports malformed PolyLine vertices after native save preparation', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([300, 400]);
    const polyline = pdf.context.register(pdf.context.obj({
      Type: 'Annot', Subtype: 'PolyLine', Rect: [20, 30, 90, 110], Vertices: [30, 40, 60, 80, 90],
    }));
    page.node.set(PDFName.of('Annots'), pdf.context.obj([polyline]));
    const bytes = await pdf.save();
    const { annotations } = await readNativePdfAnnotations(bytes);
    const saved = await writeNativePdfAnnotations(bytes, annotations, { replaceManagedAnnotations: true });
    await expect(flattenNativePdfAnnotations(saved.bytes))
      .rejects.toThrow('Cannot flatten native PolyLine annotation on page 1: invalid /Vertices');
  });

  it('removes annotation identities but embeds original form resources as page vectors', async () => {
    const source = await nativeFixture();
    const pdf = await PDFDocument.load(await flattenNativePdfAnnotations(source));
    const page = pdf.getPage(0);

    expect(page.node.get(PDFName.of('Annots'))).toBeUndefined();
    const resources = page.node.lookup(PDFName.of('Resources'), PDFDict);
    const forms = resources.lookup(PDFName.of('XObject'), PDFDict);
    expect(forms.keys()).toHaveLength(2);

    const embeddedStreams = forms.keys().map((name) => forms.lookup(name, PDFStream));
    const decoded = embeddedStreams.map((stream) =>
      new TextDecoder().decode(decodePDFRawStream(stream as PDFRawStream).decode()),
    );
    expect(decoded).toContain('q 0 0.8 0 rg 0 0 80 30 re f Q');
    expect(decoded).toContain('q BT /F1 12 Tf 0 0 Td (Original) Tj ET Q');

    const contents = page.node.lookup(PDFName.of('Contents'), PDFArray);
    const commands = Array.from({ length: contents.size() }, (_, index) =>
      new TextDecoder().decode(decodePDFRawStream(contents.lookup(index, PDFStream) as PDFRawStream).decode()),
    ).join('\n');
    expect(commands).toContain('180 70 l');
    expect(commands).toContain(' Do');
  });

  it('compensates /NoRotate at the annotation upper-left on a 90° rotated page', async () => {
    const source = await nativeFixture();
    const doc = await PDFDocument.load(source);
    const page = doc.getPage(0);
    page.setRotation(degrees(90));
    const annots = page.node.lookup(PDFName.of('Annots'), PDFArray);
    const stamp = annots.lookup(0, PDFDict);
    stamp.set(PDFName.of('F'), doc.context.obj(16));
    const output = await PDFDocument.load(await flattenNativePdfAnnotations(await doc.save()));
    expect(output.getPage(0).node.get(PDFName.of('Annots'))).toBeUndefined();
    const content = output.getPage(0).node.lookup(PDFName.of('Contents'), PDFArray);
    const operators = Array.from({ length: content.size() }, (_, index) =>
      new TextDecoder().decode(decodePDFRawStream(content.lookup(index, PDFStream) as PDFRawStream).decode()),
    ).join('\n');
    // Anchor is (20,210); the compensating CCW 90° matrix fixes this pivot
    // even though the native original annotation itself does not rotate.
    expect(noRotateCompensation([20, 180, 100, 210], 90)).toEqual([0, 1, -1, 0, 230, 190]);
    expect(operators).toContain('0 1 -1 0 230 190 cm');
    expect(operators).toContain(' Do');
  });

  it('preserves interactive hyperlinks while removing appearance-bearing review markup', async () => {
    const source = await nativeFixture();
    const doc = await PDFDocument.load(source);
    const page = doc.getPage(0);
    const annots = page.node.lookup(PDFName.of('Annots'), PDFArray);
    const link = doc.context.register(doc.context.obj({
      Type: 'Annot', Subtype: 'Link', P: page.ref,
      Rect: [50, 70, 170, 90],
      A: { S: 'URI', URI: PDFString.of('https://example.org/reference') },
    }));
    annots.push(link);
    const output = await PDFDocument.load(await flattenNativePdfAnnotations(await doc.save()));
    const remaining = output.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    expect(remaining.size()).toBe(1);
    const nativeLink = remaining.lookup(0, PDFDict);
    expect(nativeLink.get(PDFName.of('Subtype'))?.toString()).toBe('/Link');
    expect(nativeLink.lookup(PDFName.of('A'), PDFDict).get(PDFName.of('URI'))?.toString())
      .toBe(PDFString.of('https://example.org/reference').toString());
  });

  it('refuses to turn native /Redact into a misleading visual-only mask', async () => {
    const source = await nativeFixture();
    const doc = await PDFDocument.load(source);
    const page = doc.getPage(0);
    const native = page.node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    native.set(PDFName.of('Subtype'), PDFName.of('Redact'));
    await expect(flattenNativePdfAnnotations(await doc.save()))
      .rejects.toThrow('secure content removal is required');
  });

  it('fails closed rather than picking an arbitrary /AP/N when several states have no /AS', async () => {
    const source = await nativeFixture();
    const doc = await PDFDocument.load(source);
    const stamp = doc.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    const form = stamp.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N'));
    stamp.set(PDFName.of('AP'), doc.context.obj({
      N: { Approved: form, Rejected: form, Off: form },
    }));
    await expect(flattenNativePdfAnnotations(await doc.save()))
      .rejects.toThrow('ambiguous native normal appearance state');
  });

  it('keeps the visible appearance state of a stamp without retaining a clickable /Annot', async () => {
    const source = await nativeFixture();
    const doc = await PDFDocument.load(source);
    const page = doc.getPage(0);
    const stamp = page.node.lookup(PDFName.of('Annots'), PDFArray).lookup(0, PDFDict);
    const firstForm = stamp.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N'));
    stamp.set(PDFName.of('AP'), doc.context.obj({
      N: { Off: firstForm, Approved: firstForm },
    }));
    stamp.set(PDFName.of('AS'), PDFName.of('Approved'));
    const exported = await PDFDocument.load(
      await flattenNativePdfAnnotations(await doc.save()),
    );
    expect(exported.getPage(0).node.get(PDFName.of('Annots'))).toBeUndefined();
    const resources = exported.getPage(0).node.lookup(PDFName.of('Resources'), PDFDict);
    expect(resources.lookup(PDFName.of('XObject'), PDFDict).keys()).toHaveLength(2);
  });
});
