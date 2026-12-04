// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { loadArchivalFontkit } from '@/core/pdfa/lazyFontkit';
import { extractSourceSpans } from './existingTextSourceFixture';
import { applySimpleExistingTextReplacementToDocument } from '../PdfLibExistingTextReplacement';
import { describe, it, expect } from 'vitest';
import {
  buildExistingTextSpan,
} from '@/core/existing-text/model';
import {
  readExistingTextPageContentStreams,
} from '../PdfLibExistingTextContentStreams';
import {
  evaluateExistingTextUiCapability,
} from '../PdfLibExistingTextUiEvaluation';
import {
  applyReconstructedExistingTextReplacementToDocument,
} from '../PdfLibExistingTextReconstruction';
import {
  resolveBestMatchingStandard14Font,
} from '../PdfLibExistingTextFont';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { pdfLib } from '@/core/pdf/lazyPdfLib';

describe('OnBoard IR Phase E Adversarial Falsifiers', () => {
  it.each(['Hello Beautiful Big World', 'Héllü'])(
    'uses a valid embedded Type 0 subset and preserves the baseline while recovering missing glyphs (%s)',
    async replacement => {
      const lib = await pdfLib();
      const doc = await PDFDocument.create();
      doc.registerFontkit(await loadArchivalFontkit());
      const font = await doc.embedFont(await readFile(new URL('../../../core/pdf-fonts/assets/ibm-plex/IBMPlexSans-Regular.ttf', import.meta.url)), { subset: true });
      const page = doc.addPage([612, 792]);
      page.drawRectangle({ x: 45, y: 685, width: 500, height: 35, color: lib.rgb(0.9, 0.9, 0.95) });
      page.drawText('Hello', { x: 72, y: 700, font, size: 12 });
      page.drawText('Neighbor', { x: 72, y: 650, font, size: 12 });
      const bytes = await doc.save();
      const revision = 'subset-source';
      const [span, neighbor] = await extractSourceSpans(bytes, revision);
      const capability = await evaluateExistingTextUiCapability({ pdfBytes: bytes, currentRevisionId: revision, span, replacementText: replacement });
      if (capability.status !== 'native') throw new Error(JSON.stringify(capability));
      const loaded = await PDFDocument.load(bytes);
      await applySimpleExistingTextReplacementToDocument(loaded, lib, {
        currentRevisionId: revision, span, intent: capability.intent, provenance: capability.provenance,
      });
      const output = await loaded.save();
      const after = await extractSourceSpans(output, revision);
      const fragments = after.filter(item => item.text !== neighbor.text);
      expect(fragments.map(item => item.text).join('').replace(/\s/g, '')).toBe(replacement.replace(/\s/g, ''));
      expect(fragments[0].originPt).toEqual(span.originPt);
      expect(after.find(item => item.text === neighbor.text)?.originPt).toEqual(neighbor.originPt);
      const streams = await readExistingTextPageContentStreams(output, 0);
      const content = streams.streams.map(item => new TextDecoder().decode(item.decodedBytes)).join('');
      expect(content).toContain('0.9 0.9 0.95 rg');
      expect(content).not.toContain('1 1 1 rg');
    },
  );

  it('Falsifier 3: Rich style overrides must be applied to reconstructed PDF output and reflected in page graphics', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);

    const content = '1 1 1 rg 0 0 612 792 re f 0 0 0 rg BT /F1 12 Tf 1 0 0 1 72 700 Tm (Sample) Tj ET';
    const stream = doc.context.stream(content);
    page.node.set(PDFName.of('Contents'), doc.context.register(stream));
    page.node.set(PDFName.of('Resources'), doc.context.obj({
      Font: doc.context.obj({ F1: helvetica.ref }),
    }));

    const bytes = await doc.save();
    const documentKey = 'style-override-doc';

    const span = buildExistingTextSpan(
      { revisionId: documentKey, pageId: 'page-1', pageIndex: 0 },
      {
        sourceIndex: 0,
        text: 'Sample',
        transform: [12, 0, 0, 12, 72, 700],
        width: 36,
        height: 12,
        fontName: 'g_d0_f1',
        direction: 'ltr',
        hasEol: false,
      },
    );

    const styleOverride = {
      fontSizePt: 16,
      bold: true,
      colorHex: '#dc2626', // Red
    };

    const capability = await evaluateExistingTextUiCapability({
      pdfBytes: bytes,
      currentRevisionId: documentKey,
      span,
      replacementText: 'Sample New',
      styleOverride,
    });

    expect(capability.status).toBe('fallback-proved');
    if (capability.status === 'fallback-proved') {
      expect(capability.fallbackReason).toBe('STYLE_OVERRIDE');

      const loadedDoc = await PDFDocument.load(bytes);
      const lib = await pdfLib();
      const result = await applyReconstructedExistingTextReplacementToDocument(
        loadedDoc,
        lib,
        {
          currentRevisionId: documentKey,
          span,
          intent: capability.intent,
          provenance: capability.provenance,
        },
      );

      expect(result.baseFont).toBe('Helvetica-Bold');
      const savedBytes = await loadedDoc.save();
      const readStreams = await readExistingTextPageContentStreams(savedBytes, 0);
      const fullContent = readStreams.streams
        .map((s) => new TextDecoder('latin1').decode(s.decodedBytes))
        .join('\n');
      expect(fullContent).toContain('16 Tf');
    }
  });

  it('Falsifier 4: Font family mapping integrity (Serif, Monospace, Sans-Serif with Bold & Italic)', () => {
    // 1. Serif fonts
    expect(resolveBestMatchingStandard14Font(null, 'Times-Roman')).toBe('Times-Roman');
    expect(resolveBestMatchingStandard14Font({
      resourceName: 'F1',
      baseFont: 'TimesNewRomanPS-BoldItalicMT',
      cleanFontFamily: 'Times New Roman',
      isSubset: false,
      subtype: 'TrueType',
      encodingType: 'WinAnsi',
      cMap: null,
      metrics: { defaultWidthPt: 600, widths: new Map(), unitsPerEm: 1000 },
      descriptor: { fontName: 'TimesNewRomanPS-BoldItalicMT', flags: 2 | 64 | 0x40000 },
    })).toBe('Times-BoldItalic');

    // 2. Monospace fonts
    expect(resolveBestMatchingStandard14Font(null, 'Courier')).toBe('Courier');
    expect(resolveBestMatchingStandard14Font({
      resourceName: 'F2',
      baseFont: 'Consolas-Bold',
      cleanFontFamily: 'Consolas',
      isSubset: false,
      subtype: 'TrueType',
      encodingType: 'WinAnsi',
      cMap: null,
      metrics: { defaultWidthPt: 600, widths: new Map(), unitsPerEm: 1000 },
      descriptor: { fontName: 'Consolas-Bold', flags: 1 | 0x40000 },
    })).toBe('Courier-Bold');

    // 3. Sans-Serif fonts
    expect(resolveBestMatchingStandard14Font(null, 'Arial')).toBe('Helvetica');
    expect(resolveBestMatchingStandard14Font({
      resourceName: 'F3',
      baseFont: 'Arial-ItalicMT',
      cleanFontFamily: 'Arial',
      isSubset: false,
      subtype: 'TrueType',
      encodingType: 'WinAnsi',
      cMap: null,
      metrics: { defaultWidthPt: 600, widths: new Map(), unitsPerEm: 1000 },
      descriptor: { fontName: 'Arial-ItalicMT', flags: 64 },
    })).toBe('Helvetica-Oblique');
  });
});
