import { describe, expect, it } from 'vitest';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFString,
  PDFName,
  PDFRawStream,
  PDFStream,
  StandardFonts,
  decodePDFRawStream,
  rgb,
} from 'pdf-lib';
import { exportPdfA, PdfABlockerError } from '../pdfaExporter';
import {
  createDefaultPdfAMetadata,
  createDefaultPdfARemediationOptions,
} from '../types';
import { inspectIccProfileHeader } from '../srgbIccProfile';
import { parsePdfAXmpSummary } from '../xmpMetadata';
import { exportFlattenedWriterPdf } from '@/core/writer-v2/export/flattenedPdfExport';
import { generateSearchablePdf } from '@/core/ocr/export/searchablePdfGenerator';
import { composeCommittedPdf } from '@/core/document/commitPipeline';
import { readNativePdfAnnotations } from '@/core/pdf-annotations/nativeAnnotationReader';

async function buildSamplePdf(withAttachment = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const timesBold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const courier = await doc.embedFont(StandardFonts.Courier);

  const page = doc.addPage([612, 792]);
  page.drawText('PDF/A Sample Line 1', { x: 72, y: 720, font: helv, size: 12 });
  page.drawText('Times Bold Header', { x: 72, y: 700, font: timesBold, size: 14 });
  page.drawText('Courier Code', { x: 72, y: 680, font: courier, size: 10 });

  // Annotation lacking /F and non-printable link
  const linkRef = doc.context.register(
    doc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [72, 650, 200, 670],
      Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: 'https://example.com' },
    }),
  );
  page.node.set(PDFName.of('Annots'), doc.context.obj([linkRef]));
  doc.addJavaScript('open', 'app.alert("test");');
  if (withAttachment) await doc.attach(new Uint8Array([9, 8, 7]), 'project.zip', { mimeType: 'application/zip' });

  return doc.save();
}

describe('pdfaExporter', () => {
  it('preserves the page 9 PolyLine in the archival copy through native save preparation', async () => {
    const source = await PDFDocument.create();
    for (let index = 0; index < 8; index += 1) source.addPage([300, 400]);
    const page = source.addPage([300, 400]);
    const polyline = source.context.register(source.context.obj({
      Type: 'Annot', Subtype: 'PolyLine', Rect: [38, 77, 252, 250],
      Vertices: [40, 80, 140, 220, 250, 150],
      C: [0.12345, 0.25, 0.68], IC: [0.9], CA: 0.7,
      BS: { W: 2, S: 'D', D: [5, 3] }, LE: ['OpenArrow', 'Circle'],
    }));
    page.node.set(PDFName.of('Annots'), source.context.obj([polyline]));
    const bytes = await source.save();
    const { annotations } = await readNativePdfAnnotations(bytes);
    const prepared = await composeCommittedPdf({
      baseBytes: bytes,
      annotations,
      writerElements: [],
      replaceManagedAnnotations: true,
    });
    const options = createDefaultPdfARemediationOptions(
      'PDFA_2B', createDefaultPdfAMetadata('page-9-polyline.pdf'),
    );
    const result = await exportPdfA({ pdfBytes: prepared.bytes, options });
    expect(result.internalPreflightReport.internalChecksPassed).toBe(true);
    const archived = await PDFDocument.load(result.bytes);
    expect(archived.getPageCount()).toBe(9);
    const lastPage = archived.getPage(8);
    expect(lastPage.node.has(PDFName.of('Annots'))).toBe(false);
    const resources = lastPage.node.lookup(PDFName.of('Resources'), PDFDict);
    const forms = resources.lookup(PDFName.of('XObject'), PDFDict);
    expect(forms.keys()).toHaveLength(1);
    const form = forms.lookup(forms.keys()[0], PDFStream) as PDFRawStream;
    const commands = new TextDecoder().decode(decodePDFRawStream(form).decode());
    expect(commands).toContain('0.12345 0.25 0.68 RG');
    expect(commands).toContain('[5 3] 0 d');
    expect(commands).toContain('40 80 m\n140 220 l\n250 150 l\nS');
    expect(commands).toContain('0.9 g');
    expect(commands).toMatch(/\nh\nB\n/);
    const graphicsStates = resources.lookup(PDFName.of('ExtGState'), PDFDict);
    const alpha = graphicsStates.lookup(graphicsStates.keys()[0], PDFDict);
    expect(alpha.get(PDFName.of('CA'))?.toString()).toBe('0.7');
  });

  it('creates a PDF/A-2b candidate with embedded fonts, ICC OutputIntent, XMP, and Trailer /ID', async () => {
    const srcBytes = await buildSamplePdf();
    const meta = createDefaultPdfAMetadata('engineering.pdf', {
      title: 'Engineering Spec Rev A',
      author: 'QA Engineer',
      subject: 'Archival Release',
      keywords: 'iso-19005, pdfa-2b',
    });
    const options = createDefaultPdfARemediationOptions('PDFA_2B', meta);

    const result = await exportPdfA({
      pdfBytes: srcBytes,
      options,
      fileName: 'engineering.pdf',
    });

    expect(result.internalPreflightReport).toMatchObject({
      schemaVersion: 2,
      internalChecksPassed: true,
      validationStatus: 'independent-validation-required',
      validationScope: 'pdf-hub-internal-preflight-only',
    });
    expect(result.internalPreflightReport).not.toHaveProperty('passed');
    expect(result.internalPreflightReport.remainingBlockers).toHaveLength(0);
    expect(result.internalPreflightReport.remainingWarnings).toHaveLength(0);
    expect(result.postExportReport.readyWithoutRemediation).toBe(true);
    expect(result.postExportReport.hasOutputIntent).toBe(true);
    expect(result.postExportReport.hasTrailerId).toBe(true);
    expect(result.postExportReport.hasJavaScriptOrActions).toBe(false);
    expect(result.postExportReport.attachments).toHaveLength(0);
    expect(result.postExportReport.fonts.every((f) => f.embedded)).toBe(true);

    // Inspect low-level PDF objects directly
    const outDoc = await PDFDocument.load(result.bytes, { updateMetadata: false });
    expect(outDoc.context.trailerInfo.ID).toBeInstanceOf(PDFArray);

    const xmpStream = outDoc.catalog.lookup(PDFName.of('Metadata')) as PDFStream;
    expect(xmpStream.dict.get(PDFName.of('Filter'))).toBeUndefined();
    const xmpText = new TextDecoder('utf-8').decode(xmpStream.getContents());
    const xmp = parsePdfAXmpSummary(xmpText);
    expect(xmp.pdfaPart).toBe(2);
    expect(xmp.pdfaConformance).toBe('B');
    expect(xmp.title).toBe('Engineering Spec Rev A');
    expect(xmp.author).toBe('QA Engineer');

    const intents = outDoc.catalog.lookup(PDFName.of('OutputIntents'), PDFArray);
    const iccRaw = intents.lookup(0, PDFDict).lookup(PDFName.of('DestOutputProfile')) as PDFRawStream;
    const iccSummary = inspectIccProfileHeader(decodePDFRawStream(iccRaw).decode());
    expect(iccSummary.valid).toBe(true);
    expect(iccSummary.componentCount).toBe(3);

    // Surviving Link annotation should have Print flag (/F 4) set
    const annots = outDoc.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    expect(annots.lookup(0, PDFDict).get(PDFName.of('F'))?.toString()).toBe('4');
  });

  it('produces ToUnicode CMaps across all fonts in the PDF/A-2u candidate', async () => {
    const srcBytes = await buildSamplePdf();
    const options = createDefaultPdfARemediationOptions(
      'PDFA_2U',
      createDefaultPdfAMetadata('unicode.pdf'),
    );
    const result = await exportPdfA({ pdfBytes: srcBytes, options });
    expect(result.internalPreflightReport.internalChecksPassed).toBe(true);
    expect(result.postExportReport.declaredPdfAConformance).toBe('U');
    expect(result.postExportReport.fonts.every((f) => f.embedded && f.hasToUnicode)).toBe(true);
  });

  it.each(['PDFA_1B', 'PDFA_2B', 'PDFA_2U'] as const)(
    'keeps embedded bytes and file access in %s candidates',
    async (target) => {
      const source = await PDFDocument.load(await buildSamplePdf(true), { updateMetadata: false });
      const embedded = source.catalog.lookup(PDFName.of('Names'), PDFDict)
        .lookup(PDFName.of('EmbeddedFiles'), PDFDict).lookup(PDFName.of('Names'), PDFArray);
      const fileRef = embedded.get(1);
      const page = source.getPage(0);
      const annotationRef = source.context.register(source.context.obj({
        Type: 'Annot', Subtype: 'FileAttachment', Rect: [12, 14, 30, 32], FS: fileRef, F: 4,
      }));
      page.node.Annots()!.push(annotationRef);

      const result = await exportPdfA({
        pdfBytes: await source.save(), options: createDefaultPdfARemediationOptions(target),
      });
      expect(result.internalPreflightReport.validationStatus).toBe('independent-validation-required');
      expect(result.internalPreflightReport.internalChecksPassed).toBe(false);
      expect(result.internalPreflightReport.remainingWarnings).toContainEqual(expect.objectContaining({ id: 'PDFA-ATTACH' }));

      const reopened = await PDFDocument.load(result.bytes, { updateMetadata: false });
      const named = reopened.catalog.lookup(PDFName.of('Names'), PDFDict)
        .lookup(PDFName.of('EmbeddedFiles'), PDFDict).lookup(PDFName.of('Names'), PDFArray);
      const attached = reopened.getPage(0).node.Annots()!.lookup(1, PDFDict);
      expect(attached.lookup(PDFName.of('Subtype'), PDFName).decodeText()).toBe('FileAttachment');
      expect(attached.get(PDFName.of('FS'))?.toString()).toBe(named.get(1).toString());
      const payload = named.lookup(1, PDFDict)
        .lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F')) as PDFRawStream;
      expect([...decodePDFRawStream(payload).decode()]).toEqual([9, 8, 7]);
    },
  );

  it('names absent or empty layer configurations without changing order or visibility', async () => {
    const source = await PDFDocument.create();
    source.addPage();
    const group = source.context.register(source.context.obj({
      Type: 'OCG', Name: PDFString.of('Layer 1'),
    }));
    const config = source.context.register(source.context.obj({
      Name: PDFHexString.fromText(''), BaseState: 'OFF', ON: [group], Order: [[PDFString.of('Group'), group]],
    }));
    const named = source.context.register(source.context.obj({ Name: PDFString.of('Existing') }));
    source.catalog.set(PDFName.of('OCProperties'), source.context.obj({
      OCGs: [group], D: { Order: [group], OFF: [group] }, Configs: [config, named],
    }));
    const result = await exportPdfA({
      pdfBytes: await source.save(), options: createDefaultPdfARemediationOptions(),
    });
    const reopened = await PDFDocument.load(result.bytes, { updateMetadata: false });
    const props = reopened.catalog.lookup(PDFName.of('OCProperties'), PDFDict);
    const defaults = props.lookup(PDFName.of('D'), PDFDict);
    const configs = props.lookup(PDFName.of('Configs'), PDFArray);
    expect(defaults.lookup(PDFName.of('Name'), PDFString).decodeText()).toBe('Default layer configuration');
    expect(configs.lookup(0, PDFDict).lookup(PDFName.of('Name'), PDFString).decodeText()).toBe('Layer configuration 1');
    expect(configs.lookup(1, PDFDict).lookup(PDFName.of('Name'), PDFString).decodeText()).toBe('Existing');
    const before = source.catalog.lookup(PDFName.of('OCProperties'), PDFDict);
    for (const key of ['Order', 'OFF', 'ON', 'BaseState']) {
      expect(defaults.get(PDFName.of(key))?.toString()).toBe(before.lookup(PDFName.of('D'), PDFDict).get(PDFName.of(key))?.toString());
      expect(configs.lookup(0, PDFDict).get(PDFName.of(key))?.toString()).toBe(source.context.lookup(config, PDFDict).get(PDFName.of(key))?.toString());
    }
  });

  it('appends only missing groups to existing layer orders and preserves hierarchy and visibility', async () => {
    const source = await PDFDocument.create();
    source.addPage();
    const group = (name: string) => source.context.register(
      source.context.obj({ Type: 'OCG', Name: PDFString.of(name) }),
    );
    const first = group('Visible');
    const second = group('Hidden');
    const third = group('Alternate');
    const nested = source.context.register(source.context.obj([PDFString.of('Nested'), second]));
    const config = source.context.register(source.context.obj({
      Name: PDFString.of('Alternative'), Order: [first, second], OFF: [third],
    }));
    const noOrder = source.context.register(source.context.obj({ Name: PDFString.of('No order') }));
    source.catalog.set(PDFName.of('OCProperties'), source.context.obj({
      OCGs: [first, second, third],
      D: { Order: [first, nested], OFF: [second, third], RBGroups: [[second, third]] },
      Configs: [config, noOrder],
    }));

    const result = await exportPdfA({
      pdfBytes: await source.save(), options: createDefaultPdfARemediationOptions(),
    });
    const output = await PDFDocument.load(result.bytes, { updateMetadata: false });
    const props = output.catalog.lookup(PDFName.of('OCProperties'), PDFDict);
    const defaults = props.lookup(PDFName.of('D'), PDFDict);
    const configs = props.lookup(PDFName.of('Configs'), PDFArray);
    const order = defaults.lookup(PDFName.of('Order'), PDFArray);
    expect(order.asArray().map(String)).toEqual([first, nested, third].map(String));
    expect(order.lookup(1, PDFArray).asArray().map(String)).toEqual([PDFString.of('Nested'), second].map(String));
    expect(defaults.lookup(PDFName.of('OFF'), PDFArray).asArray().map(String)).toEqual([second, third].map(String));
    expect(defaults.lookup(PDFName.of('RBGroups'), PDFArray).lookup(0, PDFArray).asArray().map(String))
      .toEqual([second, third].map(String));
    expect(configs.lookup(0, PDFDict).lookup(PDFName.of('Order'), PDFArray).asArray().map(String))
      .toEqual([first, second, third].map(String));
    expect(configs.lookup(1, PDFDict).has(PDFName.of('Order'))).toBe(false);
  });

  it('makes implicit CID identity explicit without replacing maps or changing font bytes', async () => {
    const source = await PDFDocument.create();
    source.addPage();
    // Font dictionary fixtures exercise metadata without making rendered glyph claims.
    const program = source.context.register(source.context.flateStream(Uint8Array.from([1, 2, 3])));
    const hint = source.context.register(source.context.flateStream(Uint8Array.from([1])));
    const explicit = source.context.register(source.context.flateStream(Uint8Array.from([0, 0, 0, 1])));
    const descriptor = () => source.context.register(source.context.obj({
      Type: 'FontDescriptor', FontFile2: program, CIDSet: hint,
    }));
    const implicitDesc = descriptor();
    const explicitDesc = descriptor();
    const unembeddedDesc = source.context.register(source.context.obj({ Type: 'FontDescriptor' }));
    const cid = (descriptorRef: typeof implicitDesc, map?: typeof explicit) => source.context.register(
      source.context.obj({
        Type: 'Font', Subtype: 'CIDFontType2', FontDescriptor: descriptorRef,
        ...(map ? { CIDToGIDMap: map } : {}),
      }),
    );
    const implicitCid = cid(implicitDesc);
    const mappedCid = cid(explicitDesc, explicit);
    const unembeddedCid = cid(unembeddedDesc);
    const composite = source.context.register(source.context.obj({
      Type: 'Font', Subtype: 'Type0',
      DescendantFonts: [{ Type: 'Font', Subtype: 'CIDFontType2', FontDescriptor: implicitDesc }],
    }));
    const input = await source.save();
    for (const target of ['PDFA_1B', 'PDFA_2B', 'PDFA_3B'] as const) {
      const result = await exportPdfA({
        pdfBytes: input, options: createDefaultPdfARemediationOptions(target),
      });
      const output = await PDFDocument.load(result.bytes, { updateMetadata: false });
      const implicit = output.context.lookup(implicitCid, PDFDict);
      const mapped = output.context.lookup(mappedCid, PDFDict);
      const unembedded = output.context.lookup(unembeddedCid, PDFDict);
      const map = PDFName.of('CIDToGIDMap');
      const inline = output.context.lookup(composite, PDFDict)
        .lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict);
      expect(implicit.get(map)?.toString()).toBe(target === 'PDFA_1B' ? undefined : '/Identity');
      expect(inline.get(map)?.toString()).toBe(target === 'PDFA_1B' ? undefined : '/Identity');
      expect(mapped.get(map)?.toString()).toBe(explicit.toString());
      expect(unembedded.has(map)).toBe(false);
      for (const ref of [implicitDesc, explicitDesc]) {
        const font = output.context.lookup(ref, PDFDict);
        expect(font.has(PDFName.of('CIDSet'))).toBe(target === 'PDFA_1B');
        const stream = font.lookup(PDFName.of('FontFile2'), PDFStream) as PDFRawStream;
        expect([...decodePDFRawStream(stream).decode()]).toEqual([1, 2, 3]);
      }
    }
  });

  it('registers Catalog /AF & /AFRelationship attachments for PDF/A-3b', async () => {
    const srcBytes = await buildSamplePdf(true);
    const options = createDefaultPdfARemediationOptions(
      'PDFA_3B',
      createDefaultPdfAMetadata('bundle.pdf'),
    );
    const result = await exportPdfA({ pdfBytes: srcBytes, options });
    expect(result.internalPreflightReport.internalChecksPassed).toBe(true);
    expect(result.postExportReport.declaredPdfAPart).toBe(3);
    expect(result.postExportReport.attachments.length).toBeGreaterThanOrEqual(2);
    expect(result.postExportReport.attachments.every((a) => a.hasAfRelationship && a.mimeType)).toBe(true);

    const outDoc = await PDFDocument.load(result.bytes, { updateMetadata: false });
    const af = outDoc.catalog.lookup(PDFName.of('AF'), PDFArray);
    expect(af.size()).toBeGreaterThanOrEqual(2);
  });

  it('emits %PDF-1.4 with classic xref for opaque PDF/A-1b and blocks unflattened transparency', async () => {
    const opaqueDoc = await PDFDocument.create();
    const font = await opaqueDoc.embedFont(StandardFonts.Helvetica);
    const page = opaqueDoc.addPage([612, 792]);
    page.drawText('Legacy PDF/A-1b', { x: 72, y: 700, font, size: 12 });

    const r1b = await exportPdfA({
      pdfBytes: await opaqueDoc.save(),
      options: createDefaultPdfARemediationOptions('PDFA_1B', createDefaultPdfAMetadata('legacy.pdf')),
    });
    expect(r1b.internalPreflightReport.internalChecksPassed).toBe(true);
    expect(new TextDecoder('latin1').decode(r1b.bytes.subarray(0, 8))).toBe('%PDF-1.4');
    expect(r1b.postExportReport.usesObjectStreams).toBe(false);

    // Alpha transparency must fail closed on PDF/A-1b
    const transpDoc = await PDFDocument.create();
    transpDoc.addPage([612, 792]).drawRectangle({
      x: 50,
      y: 600,
      width: 100,
      height: 50,
      color: rgb(0.2, 0.4, 0.9),
      opacity: 0.5,
    });
    await expect(
      exportPdfA({
        pdfBytes: await transpDoc.save(),
        options: createDefaultPdfARemediationOptions('PDFA_1B'),
      }),
    ).rejects.toThrow(PdfABlockerError);
  });

  it('embeds Writer V2 & OCR searchable text via fontkit when archivalFontMode is enabled', async () => {
    const base = await PDFDocument.create();
    base.addPage([612, 792]);
    const baseBytes = await base.save();

    const flattened = await exportFlattenedWriterPdf({
      pdfBytes: baseBytes,
      archivalFontMode: true,
      elements: [
        {
          id: 'w1',
          documentFingerprint: 'doc-a',
          pageIndex: 0,
          type: 'richTextBox',
          rect: { x: 72, y: 650, width: 220, height: 60 },
          plainText: 'Archival Writer Café',
          style: { zIndex: 1, fontSize: 12 },
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          locked: false,
          hidden: false,
        },
      ],
    });

    const ocrPdf = await generateSearchablePdf({
      pdfBytes: flattened.bytes,
      options: { archivalFontMode: true },
      ocrResult: {
        documentFingerprint: 'doc-a',
        createdAt: '2026-01-01T00:00:00Z',
        engineId: 'tesseract',
        profileId: 'default',
        diagnostics: [],
        pages: [
          {
            pageNumber: 1,
            pageIndex: 0,
            status: 'complete',
            width: 612,
            height: 792,
            geometryProvenance: 'pdf-user-space-v2',
            words: [
              { id: 'w-ocr', pageIndex: 0, text: 'Scanned', normalizedText: 'scanned', confidence: 0.98, bbox: { x: 72, y: 500, width: 60, height: 14 } },
            ],
            lines: [],
            blocks: [],
          },
        ],
      },
    });

    const exported = await exportPdfA({
      pdfBytes: ocrPdf.bytes,
      options: createDefaultPdfARemediationOptions('PDFA_2U', createDefaultPdfAMetadata('ocr-writer.pdf')),
    });
    expect(exported.internalPreflightReport.internalChecksPassed).toBe(true);
    expect(exported.postExportReport.fonts.every((f) => f.embedded && f.hasToUnicode)).toBe(true);
  });
});
