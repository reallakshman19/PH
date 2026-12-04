// @vitest-environment node
import { extractSourceSpans, sourceParagraphFixture } from './existingTextSourceFixture';
import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import {
  clusterPageSpansIntoParagraphs,
  findParagraphForSpan,
} from '@/core/existing-text/paragraphClusterer';
import {
  reflowParagraphText,
} from '@/core/existing-text/paragraphReflowEngine';
import {
  applyExistingTextParagraphReplacementToDocument,
} from '../PdfLibExistingTextParagraphReconstruction';
import {
  buildExistingTextSpan,
} from '@/core/existing-text/model';
import {
  readExistingTextPageContentStreams,
} from '../PdfLibExistingTextContentStreams';

describe('OnBoard IR Phase F Adversarial Falsifiers: Multi-Line Paragraph Reflow & Block Editing', () => {
  it('Falsifier 1: Paragraph cluster grouping across multiple Td / line-feed text operators', async () => {
    // Generate a PDF with 3 lines spaced 14pt apart
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);

    // Construct mock page spans representing 3 lines of an introduction paragraph
    const spans = [
      buildExistingTextSpan(
        { revisionId: 'rev-1', pageId: 'page-1', pageIndex: 0 },
        {
          sourceIndex: 0,
          text: 'This is the first sentence of our executive summary.',
          transform: [12, 0, 0, 12, 72, 700],
          width: 250,
          height: 12,
          fontName: 'Helvetica',
          direction: 'ltr',
          hasEol: false,
        },
      ),
      buildExistingTextSpan(
        { revisionId: 'rev-1', pageId: 'page-1', pageIndex: 0 },
        {
          sourceIndex: 1,
          text: 'It describes the foundational architecture and scope.',
          transform: [12, 0, 0, 12, 72, 686],
          width: 260,
          height: 12,
          fontName: 'Helvetica',
          direction: 'ltr',
          hasEol: false,
        },
      ),
      buildExistingTextSpan(
        { revisionId: 'rev-1', pageId: 'page-1', pageIndex: 0 },
        {
          sourceIndex: 2,
          text: 'All stakeholders have approved the core deliverables.',
          transform: [12, 0, 0, 12, 72, 672],
          width: 255,
          height: 12,
          fontName: 'Helvetica',
          direction: 'ltr',
          hasEol: false,
        },
      ),
    ];

    const clusters = clusterPageSpansIntoParagraphs(spans);

    expect(clusters).toHaveLength(1);
    const p = clusters[0];
    expect(p.lines).toHaveLength(3);
    expect(p.fullText).toBe(
      'This is the first sentence of our executive summary. It describes the foundational architecture and scope. All stakeholders have approved the core deliverables.',
    );
    expect(p.fontSizePt).toBe(12);
    expect(p.leadingPt).toBeCloseTo(14, 0.1);
    expect(p.columnWidthPt).toBeGreaterThanOrEqual(260);

    // Bounding box must encompass all 3 lines
    expect(p.boundsPt.x).toBe(72);
    expect(p.boundsPt.width).toBeGreaterThanOrEqual(260);
    expect(p.boundsPt.height).toBeGreaterThanOrEqual(28);
  });

  it('Falsifier 2: Multi-line reflow when line 1 overflows into line 2 without column overflow', async () => {
    const span1 = buildExistingTextSpan(
      { revisionId: 'rev-1', pageId: 'page-1', pageIndex: 0 },
      {
        sourceIndex: 0,
        text: 'Short line 1',
        transform: [12, 0, 0, 12, 72, 700],
        width: 70,
        height: 12,
        fontName: 'Helvetica',
        direction: 'ltr',
        hasEol: false,
      },
    );
    const span2 = buildExistingTextSpan(
      { revisionId: 'rev-1', pageId: 'page-1', pageIndex: 0 },
      {
        sourceIndex: 1,
        text: 'Short line 2',
        transform: [12, 0, 0, 12, 72, 686],
        width: 70,
        height: 12,
        fontName: 'Helvetica',
        direction: 'ltr',
        hasEol: false,
      },
    );

    const paragraph = findParagraphForSpan(span1, [span1, span2]);
    const columnWidthPt = 150; // Constrain column width

    const expandedText =
      'This is an extensively lengthened sentence that definitely exceeds the 150pt column limit and naturally wraps onto subsequent lines smoothly.';

    const reflow = reflowParagraphText(paragraph, expandedText, { columnWidthPt });

    // Should break into at least 3 or 4 lines
    expect(reflow.lines.length).toBeGreaterThanOrEqual(3);

    // Invariant: every single wrapped line must respect the column boundary
    for (const line of reflow.lines) {
      expect(line.advanceWidthPt).toBeLessThanOrEqual(columnWidthPt);
    }

    // Baselines must descend strictly monotonically
    for (let i = 1; i < reflow.lines.length; i++) {
      expect(reflow.lines[i].baselinePt.y).toBeLessThan(reflow.lines[i - 1].baselinePt.y);
      const dy = reflow.lines[i - 1].baselinePt.y - reflow.lines[i].baselinePt.y;
      expect(dy).toBeCloseTo(paragraph.leadingPt, 0.1);
    }
  });

  it('Falsifier 3: Line contraction (reducing 3 lines to 1 line) with zero ghost text', async () => {
    const lib = await pdfLib();
    const original = ['First line to disappear.', 'Second line to disappear.', 'Third line to disappear.'];
    const { doc, spans } = await sourceParagraphFixture(original, 'rev-contract');

    const paragraph = findParagraphForSpan(spans[0], spans);
    expect(paragraph.lines).toHaveLength(3);

    // Apply contraction replacement to a single word
    const mutationResult = await applyExistingTextParagraphReplacementToDocument(
      doc,
      lib,
      {
        currentRevisionId: 'rev-contract',
        paragraph,
        intent: {
          schemaVersion: 1,
          paragraphId: paragraph.paragraphId,
          pageIndex: 0,
          originalText: paragraph.fullText,
          replacementText: 'Contracted.',
        },
      },
    );

    expect(mutationResult.originalLineCount).toBe(3);
    expect(mutationResult.reflowedLineCount).toBe(1);
    expect(mutationResult.mutationStrategy).toBe('reconstructed-block');

    const bytes = await doc.save();
    const after = await extractSourceSpans(bytes, 'rev-contract-after');
    expect(after.map(span => span.text).sort()).toEqual(['Contracted.', 'Unrelated footer']);
    expect(after.find(span => span.text === 'Contracted.')?.originPt).toEqual({ x: 72, y: 700 });
    expect(after.find(span => span.text === 'Unrelated footer')?.originPt).toEqual({ x: 72, y: 90 });
    const streams = await readExistingTextPageContentStreams(bytes, 0);
    const decoded = streams.streams.map(s => new TextDecoder().decode(s.decodedBytes)).join('\n');
    expect(decoded).not.toContain('1 1 1 rg');
  });

  it('keeps the original colored fill when reflowing a paragraph without a style override', async () => {
    const revision = 'colored-source';
    const { doc, spans: [span] } = await sourceParagraphFixture(['Original colored text.'], revision, [0.2, 0.37, 0.72]);
    const paragraph = findParagraphForSpan(span, [span]);
    const lib = await pdfLib();
    await applyExistingTextParagraphReplacementToDocument(doc, lib, {
      currentRevisionId: revision,
      paragraph,
      intent: { schemaVersion: 1, paragraphId: paragraph.paragraphId, pageIndex: 0,
        originalText: paragraph.fullText, replacementText: 'Colored replacement' },
    });
    const bytes = await doc.save();
    const streams = await readExistingTextPageContentStreams(bytes, 0);
    const appended = new TextDecoder().decode(streams.streams.at(-1)!.decodedBytes);
    expect(appended).toContain('0.2 0.37 0.72 rg');
    const after = await extractSourceSpans(bytes, 'new-color');
    expect(after.filter(item => item.text !== 'Unrelated footer').map(item => item.text).join(' ')).toBe('Colored replacement');
    expect(after.find(item => item.text === 'Unrelated footer')?.originPt).toEqual({ x: 72, y: 90 });
  });

  it('does not remove fabricated source text from a blank page', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    const revision = 'blank';
    const lib = await pdfLib();
    const { spans: [span] } = await sourceParagraphFixture(['This source is absent.'], revision);
    const paragraph = findParagraphForSpan(span, [span]);
    await expect(applyExistingTextParagraphReplacementToDocument(doc, lib, {
      currentRevisionId: revision,
      paragraph,
      intent: { schemaVersion: 1, paragraphId: paragraph.paragraphId, pageIndex: 0,
        originalText: paragraph.fullText, replacementText: 'No write expected.' },
    })).rejects.toMatchObject({ code: 'PROVENANCE_DRIFT' });
    expect(await extractSourceSpans(await doc.save(), revision)).toEqual([]);
  });

  it('Falsifier 4: Multi-line paragraph edit with font style override', async () => {
    const lib = await pdfLib();
    const { doc, spans: [span] } = await sourceParagraphFixture(['Standard normal paragraph.'], 'rev-style');

    const paragraph = findParagraphForSpan(span, [span]);

    const result = await applyExistingTextParagraphReplacementToDocument(
      doc,
      lib,
      {
        currentRevisionId: 'rev-style',
        paragraph,
        intent: {
          schemaVersion: 1,
          paragraphId: paragraph.paragraphId,
          pageIndex: 0,
          originalText: paragraph.fullText,
          replacementText: 'Bold Italic Red Multi-line Paragraph Edit',
          styleOverride: {
            bold: true,
            italic: true,
            fontSizePt: 14,
            colorHex: '#dc2626',
          },
        },
      },
    );

    expect(result.originalLineCount).toBe(1);
    expect(result.reflowedLineCount).toBeGreaterThanOrEqual(1);

    const savedBytes = await doc.save();
    const after = await extractSourceSpans(savedBytes, 'rev-style-after');
    const changed = after.filter(item => item.text !== 'Unrelated footer');
    expect(changed.map(item => item.text).join(' ')).toBe('Bold Italic Red Multi-line Paragraph Edit');
    expect(changed.every(item => item.fontSizePt === 14)).toBe(true);
    const streams = await readExistingTextPageContentStreams(savedBytes, 0);
    expect(streams.streams.map(s => new TextDecoder().decode(s.decodedBytes)).join('\n'))
      .toMatch(/0\.862[\d]* 0\.149[\d]* 0\.149[\d]* rg/);
  });

  it('Falsifier 5: Strict bounding and non-interference with adjacent paragraphs', async () => {
    // Two distinct paragraphs separated by vertical distance
    const para1Span1 = buildExistingTextSpan(
      { revisionId: 'rev-adj', pageId: 'page-1', pageIndex: 0 },
      {
        sourceIndex: 0,
        text: 'Paragraph One Line 1',
        transform: [12, 0, 0, 12, 72, 700],
        width: 120,
        height: 12,
        fontName: 'Helvetica',
        direction: 'ltr',
        hasEol: false,
      },
    );
    const para1Span2 = buildExistingTextSpan(
      { revisionId: 'rev-adj', pageId: 'page-1', pageIndex: 0 },
      {
        sourceIndex: 1,
        text: 'Paragraph One Line 2',
        transform: [12, 0, 0, 12, 72, 686],
        width: 120,
        height: 12,
        fontName: 'Helvetica',
        direction: 'ltr',
        hasEol: false,
      },
    );

    // Paragraph 2 is further down at y = 550
    const para2Span1 = buildExistingTextSpan(
      { revisionId: 'rev-adj', pageId: 'page-1', pageIndex: 0 },
      {
        sourceIndex: 2,
        text: 'Paragraph Two Line 1',
        transform: [12, 0, 0, 12, 72, 550],
        width: 120,
        height: 12,
        fontName: 'Helvetica',
        direction: 'ltr',
        hasEol: false,
      },
    );

    const allSpans = [para1Span1, para1Span2, para2Span1];
    const clusters = clusterPageSpansIntoParagraphs(allSpans);

    // Must be clustered into exactly 2 distinct paragraphs
    expect(clusters).toHaveLength(2);

    const p1 = clusters[0];
    const p2 = clusters[1];

    expect(p1.lines).toHaveLength(2);
    expect(p1.fullText).toBe('Paragraph One Line 1 Paragraph One Line 2');

    expect(p2.lines).toHaveLength(1);
    expect(p2.fullText).toBe('Paragraph Two Line 1');

    // Paragraph 1 bounds should not intersect Paragraph 2 bounds
    expect(p1.boundsPt.y).toBeGreaterThan(p2.boundsPt.y + p2.boundsPt.height);
  });
});
