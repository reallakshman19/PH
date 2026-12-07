import { describe, expect, it, vi } from 'vitest';
import { getDocument } from 'pdfjs-dist';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFPageTree,
  PDFRef,
  PDFString,
  StandardFonts,
  degrees,
} from 'pdf-lib';

import {
  buildExistingTextSpan,
  createExistingTextEditIntent,
} from '@/core/existing-text/model';
import {
  matchExistingTextSpanToContentStream,
} from '@/core/existing-text/provenanceMatcher';
import {
  readExistingTextPageContentStreams,
} from '@/adapters/pdf-text/PdfLibExistingTextContentStreams';
import { PdfLibMutationEngine } from './PdfLibMutationEngine';

async function createSimpleExistingTextPdf(): Promise<Uint8Array> {
  const doc =
    await PDFDocument.create();
  const font =
    await doc.embedFont(
      StandardFonts.Helvetica,
    );
  const page =
    doc.addPage([612, 792]);
  page.drawText('Hello', {
    x: 72,
    y: 700,
    size: 12,
    font,
  });

  const fonts =
    page.node.Resources()
      ?.lookupMaybe(
        PDFName.of('Font'),
        PDFDict,
      );
  for (
    const key
    of fonts?.keys() ?? []
  ) {
    fonts?.lookupMaybe(
      key,
      PDFDict,
    )?.set(
      PDFName.of('Encoding'),
      PDFName.of(
        'WinAnsiEncoding',
      ),
    );
  }

  return new Uint8Array(
    await doc.save(),
  );
}

async function createReconstructableExistingTextPdf(): Promise<Uint8Array> {
  const document =
    await PDFDocument.create();
  const page =
    document.addPage([
      612,
      792,
    ]);
  const fontDictionary =
    document.context.obj({
      Type: 'Font',
      Subtype: 'Type1',
      BaseFont: 'Helvetica',
      Encoding:
        'WinAnsiEncoding',
    });
  const fontRef =
    document.context.register(
      fontDictionary,
    );
  page.node.set(
    PDFName.of('Resources'),
    document.context.obj({
      Font: {
        F1: fontRef,
      },
    }),
  );
  const contentRef =
    document.context.register(
      document.context.flateStream(
        '1 1 1 rg 0 0 612 792 re f 0 0 0 rg BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET',
      ),
    );
  page.node.set(
    PDFName.of('Contents'),
    contentRef,
  );
  return new Uint8Array(
    await document.save(),
  );
}

async function existingTextMutationFixture(
  bytes: Uint8Array,
  replacementText = 'Hi',
) {
  const revisionId =
    'sha256:existing-text-test';
  const span =
    buildExistingTextSpan(
      {
        revisionId,
        pageId: 'stable-page',
        pageIndex: 0,
      },
      {
        sourceIndex: 0,
        text: 'Hello',
        transform: [
          12, 0, 0, 12, 72, 700,
        ],
        width: 30,
        height: 12,
        fontName:
          'pdfjs-font-identity',
        direction: 'ltr',
        hasEol: false,
      },
    );
  const intent =
    createExistingTextEditIntent(
      span,
      replacementText,
    );
  const content =
    await readExistingTextPageContentStreams(
      bytes,
      0,
    );
  const matched =
    matchExistingTextSpanToContentStream({
      span,
      content,
    });
  if (matched.status !== 'matched') {
    throw new Error(
      `Expected existing-text provenance, got ${matched.reason}`,
    );
  }
  return {
    revisionId,
    span,
    intent,
    provenance:
      matched.provenance,
  };
}

async function createPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  const second = doc.addPage([612, 792]);
  second.setRotation(degrees(90));
  doc.addPage([300, 500]);
  return new Uint8Array(await doc.save());
}

describe('PdfLibMutationEngine', () => {
  it('loads once and reuses the parsed document for metrics, rotation and commit', async () => {
    const bytes = await createPdf();
    const loadSpy = vi.spyOn(PDFDocument, 'load');

    const engine = new PdfLibMutationEngine();
    const session = await engine.open({ bytes });

    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(session.pageCount).toBe(3);
    expect(session.getPageMetrics(0)).toMatchObject({
      width: 595,
      height: 842,
      rotation: 0,
    });
    expect(session.getPageMetrics(1)).toMatchObject({
      width: 612,
      height: 792,
      rotation: 90,
    });

    session.rotatePages([0, 1, 2], 90);
    session.rotatePages([0, 2], 180);

    const committed = await session.commit();

    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(committed.pageCount).toBe(3);

    loadSpy.mockRestore();

    const reopened = await PDFDocument.load(committed.bytes);
    expect(
      reopened.getPages().map((page) => page.getRotation().angle),
    ).toEqual([270, 180, 270]);

    session.dispose();
  });

  it('reuses the committed parsed graph only for the exact returned revision and discards uncommitted edits',async()=>{
    const source=await createPdf(),engine=new PdfLibMutationEngine({retainCommitted:true});
    const loadSpy=vi.spyOn(PDFDocument,'load');
    try{
      const first=await engine.open({bytes:source});
      first.rotatePages([0],90);
      const committed=await first.commit();first.dispose();
      const second=await engine.open({bytes:committed.bytes});
      expect(loadSpy).toHaveBeenCalledTimes(1);
      expect(second.getPageMetrics(0).rotation).toBe(90);
      second.rotatePages([0],90);second.dispose();
      const third=await engine.open({bytes:committed.bytes});
      expect(loadSpy).toHaveBeenCalledTimes(2);
      expect(third.getPageMetrics(0).rotation).toBe(90);
      third.rotatePages([0],90);
      const next=await third.commit();third.dispose();
      const fourth=await engine.open({bytes:next.bytes.slice()});
      expect(loadSpy).toHaveBeenCalledTimes(3);
      expect(fourth.getPageMetrics(0).rotation).toBe(180);
      fourth.dispose();
      const reopened=await PDFDocument.load(next.bytes);
      expect(reopened.getPage(0).getRotation().angle).toBe(180);
    }finally{engine.clearRetained();loadSpy.mockRestore();}
  });

  it('fails closed after commit', async () => {
    const engine = new PdfLibMutationEngine();
    const session = await engine.open({
      bytes: await createPdf(),
    });

    await session.commit();

    expect(() => session.getPageMetrics(0)).toThrow(
      /session is committed/i,
    );
    expect(() => session.rotatePages([0], 90)).toThrow(
      /session is committed/i,
    );
    await expect(session.commit()).rejects.toThrow(
      /session is committed/i,
    );

    session.dispose();
    session.dispose();
  });

  it('rejects invalid page indices before mutation', async () => {
    const engine = new PdfLibMutationEngine();
    const session = await engine.open({
      bytes: await createPdf(),
    });

    expect(() => session.getPageMetrics(9)).toThrow(
      /outside 0\.\.2/,
    );
    expect(() => session.rotatePages([-1], 90)).toThrow(
      /outside 0\.\.2/,
    );

    session.dispose();
  });

  it('honors cancellation before session open', async () => {
    const controller = new AbortController();
    controller.abort('test');

    const engine = new PdfLibMutationEngine();

    await expect(
      engine.open({
        bytes: await createPdf(),
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({
      code: 'OPERATION_CANCELLED',
    });
  });

  it('reorders existing page and annotation objects without rewriting their references or catalog', async () => {
    const source = await PDFDocument.create();
    const first = source.addPage([200, 300]);
    const second = source.addPage([210, 310]);
    const ctx = source.context;
    const tree = source.catalog.Pages();
    const treeRef = source.catalog.get(PDFName.of('Pages'))!;
    const branch = PDFPageTree.withContext(ctx, treeRef as PDFRef);
    const branchRef = ctx.register(branch);
    branch.set(PDFName.of('Count'), PDFNumber.of(1));
    branch.Kids().push(first.ref);
    branch.set(PDFName.of('MediaBox'), ctx.obj([0, 0, 200, 300]));
    branch.set(PDFName.of('CropBox'), ctx.obj([5, 8, 195, 290]));
    branch.set(PDFName.of('Rotate'), PDFNumber.of(90));
    tree.Kids().set(0, branchRef);
    first.node.setParent(branchRef);
    first.node.delete(PDFName.of('MediaBox'));

    const ap = ctx.register(ctx.flateStream('q Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20] }));
    const note = ctx.obj({ Type: 'Annot', Subtype: 'Text', P: first.ref, Rect: [20, 40, 40, 60], Contents: PDFString.of('First page note'), NM: PDFString.of('shared-note-name'), AP: { N: ap } });
    const noteRef = ctx.register(note);
    const popupRef = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Parent: noteRef, P: first.ref, Rect: [45, 40, 90, 70] }));
    note.set(PDFName.of('Popup'), popupRef);
    first.node.set(PDFName.of('Annots'), ctx.obj([noteRef, popupRef]));
    const otherRef = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', P: second.ref, Rect: [20, 40, 40, 60], NM: PDFString.of('shared-note-name'), Contents: PDFString.of('Second page note') }));
    second.node.set(PDFName.of('Annots'), ctx.obj([otherRef]));
    source.catalog.set(PDFName.of('OpenAction'), ctx.obj([first.ref, 'Fit']));
    await source.attach(new Uint8Array([1, 2, 3]), 'original.txt');
    const bytes = await source.save();

    const session = await new PdfLibMutationEngine().open({ bytes });
    await session.reorderPages([1, 0]);
    const result = await session.commit();
    const reopened = await PDFDocument.load(result.bytes);
    const after = reopened.getPages();
    expect(after.map(p => p.ref.toString())).toEqual([second.ref.toString(), first.ref.toString()]);
    expect(after.map(p => p.node.Annots()?.asArray().map(String))).toEqual([[String(otherRef)], [String(noteRef), String(popupRef)]]);
    const moved = reopened.context.lookup(noteRef, PDFDict);
    expect(String(moved.get(PDFName.of('P')))).toBe(String(first.ref));
    expect(String(moved.get(PDFName.of('Popup')))).toBe(String(popupRef));
    expect(String(moved.lookup(PDFName.of('AP'), PDFDict).get(PDFName.of('N')))).toBe(String(ap));
    expect(String(reopened.context.lookup(popupRef, PDFDict).get(PDFName.of('Parent')))).toBe(String(noteRef));
    expect(after[1]!.getSize()).toEqual({ width: 200, height: 300 });
    expect(after[1]!.getCropBox()).toEqual({ x: 5, y: 8, width: 190, height: 282 });
    expect(after[1]!.getRotation().angle).toBe(90);
    expect(String(reopened.catalog.get(PDFName.of('Pages')))).toBe(String(treeRef));
    expect(String(reopened.catalog.lookup(PDFName.of('OpenAction'), PDFArray).get(0))).toBe(String(first.ref));
    expect(reopened.catalog.lookup(PDFName.of('Names'), PDFDict).has(PDFName.of('EmbeddedFiles'))).toBe(true);
  });

  it('reuses one input parse across structural page mutations', async () => {
    const source = await PDFDocument.create();
    for (const [width, height] of [
      [100, 200],
      [110, 210],
      [120, 220],
      [130, 230],
    ]) {
      source.addPage([width, height]);
    }
    const bytes = new Uint8Array(await source.save());
    const loadSpy = vi.spyOn(PDFDocument, 'load');

    const engine = new PdfLibMutationEngine();
    const session = await engine.open({ bytes });

    await session.reorderPages([3, 1, 0, 2]);
    await session.duplicatePages([1]);
    await session.removePages([3]);
    session.insertBlankPage(2, {
      width: 300,
      height: 400,
    });

    expect(session.pageCount).toBe(5);
    expect(session.getPageMetrics(0)).toMatchObject({
      width: 130,
      height: 230,
    });
    expect(session.getPageMetrics(1)).toMatchObject({
      width: 110,
      height: 210,
    });
    expect(session.getPageMetrics(2)).toMatchObject({
      width: 300,
      height: 400,
    });
    expect(session.getPageMetrics(3)).toMatchObject({
      width: 110,
      height: 210,
    });
    expect(session.getPageMetrics(4)).toMatchObject({
      width: 120,
      height: 220,
    });

    const committed = await session.commit();

    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(committed.pageCount).toBe(5);

    loadSpy.mockRestore();
    session.dispose();
  });

  it('preserves unrelated native catalog entries when deleting pages and writing new PageLabels', async () => {
    const source = await PDFDocument.load(await createPdf());
    source.catalog.set(
      PDFName.of('WP05NativeSentinel'),
      PDFHexString.fromText('retain-source-metadata'),
    );
    source.catalog.set(
      PDFName.of('PageLabels'),
      source.context.obj({
        Nums: [0, { P: PDFHexString.fromText('Cover') }, 1, { S: PDFName.of('r') }],
      }),
    );
    const before = new Uint8Array(await source.save());

    const engine = new PdfLibMutationEngine();
    const session = await engine.open({ bytes: before });
    await session.removePages([0]);
    session.setPageLabels([
      { startPageIndex: 0, style: 'roman-lower' },
    ]);
    const committed = await session.commit();
    const reopened = await PDFDocument.load(committed.bytes);

    expect(committed.pageCount).toBe(2);
    expect(reopened.getPageCount()).toBe(2);
    expect(
      reopened.catalog.lookupMaybe(
        PDFName.of('WP05NativeSentinel'),
        PDFHexString,
      )?.decodeText(),
    ).toBe('retain-source-metadata');
    const labels = reopened.catalog.lookupMaybe(PDFName.of('PageLabels'), PDFDict);
    const nums = labels?.lookupMaybe(PDFName.of('Nums'), PDFArray);
    expect(nums?.size()).toBe(2);
    expect(nums?.lookupMaybe(0, PDFNumber)?.asNumber()).toBe(0);
    expect(
      nums?.lookupMaybe(1, PDFDict)?.lookupMaybe(PDFName.of('S'), PDFName)?.asString(),
    ).toBe('/r');

    // A native mutation may not alter the source byte buffer in place.
    expect(before.byteLength).toBeGreaterThan(0);
    const originallyParsed = await PDFDocument.load(before);
    expect(originallyParsed.getPageCount()).toBe(3);
  });

  it('preserves actual selected link destinations and page labels in extracted native output',async()=>{
    const doc=await PDFDocument.create(),a=doc.addPage([200,300]),b=doc.addPage([210,310]),c=doc.addPage([220,320]);
    const n=PDFName.of,ctx=doc.context;
    const link=(fields:Record<string,PDFArray|PDFDict>)=>ctx.register(ctx.obj({Type:'Annot',Subtype:'Link',P:a.ref,Rect:[10,20,40,50],...fields}));
    const refs=[
      link({Dest:ctx.obj([b.ref,'Fit'])}),
      link({A:ctx.obj({S:'GoTo',D:PDFString.of('target')})}),
      link({Dest:ctx.obj([c.ref,'Fit'])}),
      link({A:ctx.obj({S:'URI',URI:PDFString.of('https://example.com')})}),
    ];
    a.node.set(n('Annots'),ctx.obj(refs));
    doc.catalog.set(n('Names'),ctx.obj({Dests:{Names:[PDFString.of('target'),ctx.obj([b.ref,'XYZ',12,34,1])]}}));
    doc.catalog.set(n('PageLabels'),ctx.obj({Nums:[0,{S:'D',P:PDFString.of('ENG-'),St:11}]}));
    const session=await new PdfLibMutationEngine().open({bytes:await doc.save()});
    const extracted=await session.extractPages([0,1],true);
    const result=await PDFDocument.load(extracted.bytes);
    const pages=result.getPages(),annots=pages[0].node.Annots()!;
    expect(result.getPageCount()).toBe(2);
    expect(String(annots.lookup(0,PDFDict).lookup(n('Dest'),PDFArray).get(0))).toBe(String(pages[1].ref));
    const named=annots.lookup(1,PDFDict).lookup(n('A'),PDFDict).lookup(n('D'),PDFArray);
    expect(String(named.get(0))).toBe(String(pages[1].ref));
    expect(named.lookup(2,PDFNumber).asNumber()).toBe(12);
    expect(annots.lookup(2,PDFDict).has(n('Dest'))).toBe(false);
    expect(annots.lookup(3,PDFDict).lookup(n('A'),PDFDict).get(n('S'))).toBe(n('URI'));
    const labels=result.catalog.lookup(n('PageLabels'),PDFDict).lookup(n('Nums'),PDFArray);
    expect(labels.lookup(1,PDFDict).lookup(n('St'),PDFNumber).asNumber()).toBe(11);
    expect(session.takeDependencyWarnings().join(' ')).toContain('Copied local link target');
    expect(session.pageCount).toBe(3);
    session.dispose();
  });

  it('rebinds donor and duplicated links to actual destination-document pages',async()=>{
    const doc=await PDFDocument.create(),a=doc.addPage([200,300]),b=doc.addPage([210,310]),n=PDFName.of,ctx=doc.context;
    a.node.set(n('Annots'),ctx.obj([ctx.register(ctx.obj({Type:'Annot',Subtype:'Link',P:a.ref,Rect:[10,20,40,50],Dest:[b.ref,'Fit']}))]));
    const destination=await PDFDocument.create();destination.addPage([100,100]);
    const session=await new PdfLibMutationEngine().open({bytes:await destination.save()});
    await session.insertPdf(1,await doc.save());
    await session.duplicatePages([1]);
    const result=await PDFDocument.load((await session.commit()).bytes),pages=result.getPages();
    expect(pages).toHaveLength(4);
    for(const page of [pages[1],pages[2]]){
      const dest=page.node.Annots()!.lookup(0,PDFDict).lookup(n('Dest'),PDFArray);
      expect(String(dest.get(0))).toBe(String(pages[3].ref));
    }
  });

  it('reopens a transferred native outline hierarchy with only actual selected destinations',async()=>{
    const source=await PDFDocument.create(),first=source.addPage([200,300]),second=source.addPage([200,300]);
    const n=PDFName.of,ctx=source.context;
    const root=ctx.obj({Type:'Outlines'}),rootRef=ctx.register(root);
    const parent=ctx.obj({Title:PDFString.of('Source parent'),Parent:rootRef,Dest:[first.ref,'Fit'],Count:-1}),parentRef=ctx.register(parent);
    const child=ctx.obj({Title:PDFString.of('Source child'),Parent:parentRef,Dest:[second.ref,'Fit']}),childRef=ctx.register(child);
    parent.set(n('First'),childRef);parent.set(n('Last'),childRef);
    root.set(n('First'),parentRef);root.set(n('Last'),parentRef);root.set(n('Count'),PDFNumber.of(1));
    source.catalog.set(n('Outlines'),rootRef);
    const session=await new PdfLibMutationEngine().open({bytes:await source.save()});
    try{
      const extracted=await session.extractPages([1],true);
      const pdf=await PDFDocument.load(extracted.bytes);
      const hierarchy=pdf.catalog.lookup(n('Outlines'),PDFDict);
      const heading=hierarchy.lookup(n('First'),PDFDict),leaf=heading.lookup(n('First'),PDFDict);
      expect(heading.lookup(n('Title'),PDFString).decodeText()).toBe('Source parent');
      expect(heading.has(n('Dest'))).toBe(false);
      expect(heading.lookup(n('Count'),PDFNumber).asNumber()).toBe(-1);
      expect(leaf.lookup(n('Title'),PDFString).decodeText()).toBe('Source child');
      expect(String(leaf.lookup(n('Dest'),PDFArray).get(0))).toBe(String(pdf.getPage(0).ref));
      expect(String(leaf.get(n('Parent')))).toBe(String(hierarchy.get(n('First'))));
      expect(extracted.warnings?.join(' ')).toContain('unavailable destination');
    }finally{session.dispose();}
  });

  it('retains actual donor form font resources and values across a colliding resource name',async()=>{
    const n=PDFName.of,source=await PDFDocument.create(),page=source.addPage([200,300]);
    const donorFont=await source.embedFont(StandardFonts.Courier);
    const field=source.getForm().createTextField('DonorValue');
    field.setText('SOURCE VALUE');field.addToPage(page,{x:20,y:30,width:120,height:20,font:donorFont});
    const sourceBytes=await source.save();
    const donor=await PDFDocument.load(sourceBytes);
    const donorAcro=donor.catalog.lookup(n('AcroForm'),PDFDict);
    const donorFields=donorAcro.lookup(n('Fields'),PDFArray);
    const donorRoot=donorFields.lookup(0,PDFDict);
    const donorFontRef=donor.context.enumerateIndirectObjects().find(([,value])=>value instanceof PDFDict&&value.get(n('BaseFont'))===n('Courier'))?.[0];
    expect(donorFontRef).toBeDefined();
    donorAcro.set(n('DR'),donor.context.obj({Font:{SourceFont:donorFontRef!}}));
    donorRoot.set(n('DA'),PDFString.of('/SourceFont 11 Tf 0 g'));
    const target=await PDFDocument.create();target.addPage([200,300]);
    const targetFont=await target.embedFont(StandardFonts.Helvetica);
    target.getForm();
    const targetAcro=target.catalog.lookup(n('AcroForm'),PDFDict);
    targetAcro.set(n('DR'),target.context.obj({Font:{SourceFont:targetFont.ref}}));
    const session=await new PdfLibMutationEngine().open({bytes:await target.save()});
    try{
      await session.insertPdf(1,await donor.save({updateFieldAppearances:false}));
      const output=await PDFDocument.load((await session.commit()).bytes);
      expect(output.getForm().getTextField('DonorValue').getText()).toBe('SOURCE VALUE');
      const acro=output.catalog.lookup(n('AcroForm'),PDFDict);
      const fonts=acro.lookup(n('DR'),PDFDict).lookup(n('Font'),PDFDict);
      expect(fonts.lookup(n('SourceFont'),PDFDict).get(n('BaseFont'))).toBe(n('Helvetica'));
      expect(fonts.lookup(n('SourceFont__2'),PDFDict).get(n('BaseFont'))).toBe(n('Courier'));
      const imported=acro.lookup(n('Fields'),PDFArray).lookup(0,PDFDict);
      const da=imported.lookup(n('DA'));
      expect(da instanceof PDFString||da instanceof PDFHexString?da.decodeText():'').toContain('/SourceFont__2 11 Tf');
    }finally{session.dispose();}
  });

  it('validates structural mutations before committing', async () => {
    const engine = new PdfLibMutationEngine();
    const session = await engine.open({
      bytes: await createPdf(),
    });

    await expect(
      session.reorderPages([0, 0, 2]),
    ).rejects.toThrow(/valid page permutation/i);

    await expect(
      session.removePages([0, 1, 2]),
    ).rejects.toThrow(/cannot remove all pages/i);

    session.dispose();
  });


  it('reuses the active parse while donor PDFs are parsed only when consumed', async () => {
    const active = await PDFDocument.create();
    active.addPage([100, 200]);
    active.addPage([110, 210]);
    const activeBytes = new Uint8Array(await active.save());

    const insertDonor = await PDFDocument.create();
    insertDonor.addPage([200, 300]);
    insertDonor.addPage([210, 310]);
    const insertBytes = new Uint8Array(
      await insertDonor.save(),
    );

    const mergeDonor = await PDFDocument.create();
    mergeDonor.addPage([300, 400]);
    const mergeBytes = new Uint8Array(
      await mergeDonor.save(),
    );

    const replaceDonor = await PDFDocument.create();
    replaceDonor.addPage([400, 500]);
    const replaceBytes = new Uint8Array(
      await replaceDonor.save(),
    );

    const loadSpy = vi.spyOn(PDFDocument, 'load');

    const engine = new PdfLibMutationEngine();
    const session = await engine.open({
      bytes: activeBytes,
    });

    await session.insertPdf(1, insertBytes);
    await session.appendPdfs([mergeBytes]);
    await session.replacePage(
      0,
      replaceBytes,
      0,
    );

    expect(session.pageCount).toBe(5);
    expect(session.getPageMetrics(0)).toMatchObject({
      width: 400,
      height: 500,
    });
    expect(session.getPageMetrics(1)).toMatchObject({
      width: 200,
      height: 300,
    });
    expect(session.getPageMetrics(2)).toMatchObject({
      width: 210,
      height: 310,
    });
    expect(session.getPageMetrics(3)).toMatchObject({
      width: 110,
      height: 210,
    });
    expect(session.getPageMetrics(4)).toMatchObject({
      width: 300,
      height: 400,
    });

    const committed = await session.commit();

    expect(committed.pageCount).toBe(5);
    expect(loadSpy).toHaveBeenCalledTimes(4);

    loadSpy.mockRestore();
    session.dispose();
  });

  it('inserts selective donor pages when donorPageIndices is specified', async () => {
    const activeDoc = await PDFDocument.create();
    activeDoc.addPage([100, 200]);
    activeDoc.addPage([110, 210]);
    const activeBytes = new Uint8Array(await activeDoc.save());

    const donorDoc = await PDFDocument.create();
    donorDoc.addPage([200, 300]);
    donorDoc.addPage([210, 310]);
    donorDoc.addPage([220, 320]);
    const donorBytes = new Uint8Array(await donorDoc.save());

    const engine = new PdfLibMutationEngine();
    const session = await engine.open({ bytes: activeBytes });

    await session.insertPdf(1, donorBytes, [0, 2]);

    expect(session.pageCount).toBe(4);
    expect(session.getPageMetrics(0)).toMatchObject({ width: 100, height: 200 });
    expect(session.getPageMetrics(1)).toMatchObject({ width: 200, height: 300 });
    expect(session.getPageMetrics(2)).toMatchObject({ width: 220, height: 320 });
    expect(session.getPageMetrics(3)).toMatchObject({ width: 110, height: 210 });

    const committed = await session.commit();
    expect(committed.pageCount).toBe(4);
    session.dispose();
  });

  it('validates donor replacement page indices inside the session', async () => {
    const donor = await PDFDocument.create();
    donor.addPage([200, 300]);

    const engine = new PdfLibMutationEngine();
    const session = await engine.open({
      bytes: await createPdf(),
    });

    await expect(
      session.replacePage(
        0,
        new Uint8Array(await donor.save()),
        9,
      ),
    ).rejects.toThrow(/Donor page index 9/);

    session.dispose();
  });

  it('writes PageLabels inside the active session before its single commit', async () => {
    const bytes = await createPdf();
    const loadSpy = vi.spyOn(PDFDocument, 'load');

    const engine = new PdfLibMutationEngine();
    const session = await engine.open({ bytes });

    session.setPageLabels([
      {
        startPageIndex: 0,
        prefix: 'Cover',
      },
      {
        startPageIndex: 1,
        style: 'roman-lower',
      },
    ]);

    const committed = await session.commit();

    expect(loadSpy).toHaveBeenCalledTimes(1);
    loadSpy.mockRestore();

    const reopened = await PDFDocument.load(
      committed.bytes,
    );
    const labels = reopened.catalog.lookupMaybe(
      PDFName.of('PageLabels'),
      PDFDict,
    );
    const nums = labels?.lookupMaybe(
      PDFName.of('Nums'),
      PDFArray,
    );

    expect(nums?.size()).toBe(4);
    expect(
      nums?.lookupMaybe(0, PDFNumber)?.asNumber(),
    ).toBe(0);
    expect(
      nums?.lookupMaybe(2, PDFNumber)?.asNumber(),
    ).toBe(1);

    session.dispose();
  });

  it('draws text and visual masks without reparsing the active revision', async () => {
    const bytes = await createPdf();
    const loadSpy = vi.spyOn(PDFDocument, 'load');

    const engine = new PdfLibMutationEngine();
    const session = await engine.open({ bytes });

    await session.drawText([
      {
        pageIndex: 0,
        text: 'SESSION TEXT',
        xPt: 40,
        yPt: 100,
        fontSizePt: 12,
        color: '#112233',
        opacity: 0.9,
        align: 'left',
      },
      {
        pageIndex: 1,
        text: 'CENTERED',
        xPt: 20,
        yPt: 80,
        fontSizePt: 10,
        color: '#000000',
        opacity: 1,
        align: 'center',
        rotationDegrees: 90,
      },
    ]);
    session.drawVisualMasks([
      {
        pageIndex: 0,
        xPt: 30,
        yFromTopPt: 40,
        widthPt: 90,
        heightPt: 20,
        fillColor: '#ffffff',
      },
    ]);

    const committed = await session.commit();

    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(committed.pageCount).toBe(3);
    loadSpy.mockRestore();
    session.dispose();

    const pdf = await getDocument({
      data: committed.bytes.slice(),
    }).promise;
    try {
      const first = await pdf.getPage(1);
      const firstText = await first.getTextContent();
      expect(
        firstText.items
          .flatMap((item) =>
            'str' in item && typeof item.str === 'string'
              ? [item.str]
              : [],
          )
          .join(' '),
      ).toContain('SESSION TEXT');

      const second = await pdf.getPage(2);
      const secondText = await second.getTextContent();
      expect(
        secondText.items
          .flatMap((item) =>
            'str' in item && typeof item.str === 'string'
              ? [item.str]
              : [],
          )
          .join(' '),
      ).toContain('CENTERED');

      first.cleanup();
      second.cleanup();
    } finally {
      await pdf.destroy();
    }
  });


  it('replaces bounded existing text inside the active parse and commits once', async () => {
    const bytes =
      await createSimpleExistingTextPdf();
    const fixture =
      await existingTextMutationFixture(
        bytes,
      );
    const loadSpy =
      vi.spyOn(
        PDFDocument,
        'load',
      );

    const engine =
      new PdfLibMutationEngine();
    const session =
      await engine.open({
        bytes,
      });

    await session.replaceExistingText({
      currentRevisionId:
        fixture.revisionId,
      span: fixture.span,
      intent: fixture.intent,
      provenance:
        fixture.provenance,
    });
    const committed =
      await session.commit();

    expect(loadSpy)
      .toHaveBeenCalledTimes(1);
    expect(committed.pageCount)
      .toBe(1);

    loadSpy.mockRestore();
    session.dispose();

    const reopened =
      await readExistingTextPageContentStreams(
        committed.bytes,
        0,
      );
    const afterSpan =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:after',
          pageId:
            'stable-page',
          pageIndex: 0,
        },
        {
          sourceIndex: 0,
          text: 'Hi',
          transform: [
            12, 0, 0, 12, 72, 700,
          ],
          width: 30,
          height: 12,
          fontName:
            'pdfjs-font-identity',
          direction: 'ltr',
          hasEol: false,
        },
      );
    expect(
      matchExistingTextSpanToContentStream({
        span: afterSpan,
        content: reopened,
      }).status,
    ).toBe('matched');
  });

  it('rejects native overflow before mutating the active session document', async () => {
    const bytes =
      await createSimpleExistingTextPdf();
    const fixture =
      await existingTextMutationFixture(
        bytes,
        'World',
      );

    const engine =
      new PdfLibMutationEngine();
    const session =
      await engine.open({
        bytes,
      });

    await expect(
      session.replaceExistingText({
        currentRevisionId:
          fixture.revisionId,
        span: fixture.span,
        intent: fixture.intent,
        provenance:
          fixture.provenance,
      }),
    ).rejects.toMatchObject({
      code:
        'NATIVE_REPLACEMENT_OVERFLOW',
    });

    const committed =
      await session.commit();
    session.dispose();

    const reopened =
      await readExistingTextPageContentStreams(
        committed.bytes,
        0,
      );
    expect(
      matchExistingTextSpanToContentStream({
        span: fixture.span,
        content: reopened,
      }).status,
    ).toBe('matched');
  });

  it('reconstructs overflow text from same-document proof without reparsing the active revision', async () => {
    const bytes =
      await createReconstructableExistingTextPdf();
    const fixture =
      await existingTextMutationFixture(
        bytes,
        'World',
      );
    const loadSpy =
      vi.spyOn(
        PDFDocument,
        'load',
      );

    const engine =
      new PdfLibMutationEngine();
    const session =
      await engine.open({
        bytes,
      });

    const reconstructed =
      await session.reconstructExistingText({
        currentRevisionId:
          fixture.revisionId,
        span: fixture.span,
        intent: fixture.intent,
        provenance:
          fixture.provenance,
      });

    expect(reconstructed)
      .toMatchObject({
        pageIndex: 0,
        originalText: 'Hello',
        replacementText:
          'World',
        baseFont:
          'Helvetica',
        nativeFit: {
          status:
            'overflows',
        },
        proof: {
          backgroundColorHex:
            '#ffffff',
          targetTextColorHex:
            '#000000',
          foreignPaintIntersections:
            0,
        },
      });

    const committed =
      await session.commit();

    expect(loadSpy)
      .toHaveBeenCalledTimes(1);
    loadSpy.mockRestore();
    session.dispose();

    const pdf =
      await getDocument({
        data:
          committed.bytes.slice(),
      }).promise;
    try {
      const page =
        await pdf.getPage(1);
      const content =
        await page.getTextContent();
      const text =
        content.items
          .flatMap((item) =>
            'str' in item
            && typeof item.str
              === 'string'
              ? [item.str]
              : [],
          )
          .join(' ');
      // Reconstructed replacement is intentionally visual: source text remains
      // extractable while the replacement is appended above the proved mask.
      expect(text)
        .toContain('Hello');
      expect(text)
        .toContain('World');
      page.cleanup();
    } finally {
      await pdf.destroy();
    }
  });

  it('rejects non-ASCII reconstructed text at the mutation-session boundary', async () => {
    const bytes =
      await createReconstructableExistingTextPdf();
    const fixture =
      await existingTextMutationFixture(
        bytes,
        'café',
      );

    const engine =
      new PdfLibMutationEngine();
    const session =
      await engine.open({
        bytes,
      });

    await expect(
      session.reconstructExistingText({
        currentRevisionId:
          fixture.revisionId,
        span: fixture.span,
        intent: fixture.intent,
        provenance:
          fixture.provenance,
      }),
    ).rejects.toMatchObject({
      code:
        'UNSUPPORTED_REPLACEMENT_TEXT',
    });

    session.dispose();
  });

  it('fails closed when current-session paint changes invalidate reconstructed clearance', async () => {
    const bytes =
      await createReconstructableExistingTextPdf();
    const fixture =
      await existingTextMutationFixture(
        bytes,
        'World',
      );

    const engine =
      new PdfLibMutationEngine();
    const session =
      await engine.open({
        bytes,
      });

    await session.drawText([
      {
        pageIndex: 0,
        text: 'FOREIGN',
        xPt: 10,
        yPt: 10,
        fontSizePt: 8,
        color: '#000000',
        opacity: 1,
        align: 'left',
      },
    ]);

    await expect(
      session.reconstructExistingText({
        currentRevisionId:
          fixture.revisionId,
        span: fixture.span,
        intent: fixture.intent,
        provenance:
          fixture.provenance,
      }),
    ).rejects.toMatchObject({
      code:
        'RECONSTRUCTED_VISUAL_CLEARANCE_UNPROVED',
    });

    session.dispose();
  });

  it('applies a resolved professional header/footer plan without reparsing the active revision', async () => {
    const bytes = await createPdf();
    const loadSpy = vi.spyOn(PDFDocument, 'load');

    const engine = new PdfLibMutationEngine();
    const session = await engine.open({ bytes });

    const rendered = await session.applyHeaderFooter(
      [
        {
          pageIndex: 0,
          layout: {
            leftMarginPt: 36,
            rightMarginPt: 36,
            headerOffsetFromTopPt: 24,
            footerOffsetFromBottomPt: 24,
          },
          footer: {
            right: {
              kind: 'text',
              text: 'HF SESSION',
              style: {
                fontFamily: 'Inter',
                fontSizePt: 10,
                fontWeight: 'normal',
                fontStyle: 'normal',
                color: '#202020',
                opacity: 1,
              },
            },
            separator: {
              thicknessPt: 0.5,
              color: '#808080',
              opacity: 1,
              insetLeftPt: 0,
              insetRightPt: 0,
            },
          },
        },
      ],
      {},
    );

    expect(rendered.warnings.join('\n')).toMatch(
      /Helvetica fallback/,
    );

    const committed = await session.commit();

    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(committed.pageCount).toBe(3);
    loadSpy.mockRestore();
    session.dispose();

    const pdf = await getDocument({
      data: committed.bytes.slice(),
    }).promise;
    try {
      const page = await pdf.getPage(1);
      const textContent = await page.getTextContent();
      expect(
        textContent.items
          .flatMap((item) =>
            'str' in item && typeof item.str === 'string'
              ? [item.str]
              : [],
          )
          .join(' '),
      ).toContain('HF SESSION');
      page.cleanup();
    } finally {
      await pdf.destroy();
    }
  });

});
