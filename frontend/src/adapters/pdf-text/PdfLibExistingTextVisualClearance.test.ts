import { readFile } from 'node:fs/promises';
import { URL as NodeURL } from 'node:url';
import {
  PDFDocument,
  PDFDict,
  PDFName,
  StandardFonts,
} from 'pdf-lib';
import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  buildExistingTextSpan,
  createExistingTextEditIntent,
} from '@/core/existing-text/model';
import {
  matchExistingTextSpanToContentStream,
} from '@/core/existing-text/provenanceMatcher';
import {
  assessExistingTextEditPolicy,
} from '@/core/existing-text/fitPolicy';
import {
  readExistingTextPageContentStreams,
} from './PdfLibExistingTextContentStreams';
import {
  analyzeExistingTextVisualClearance,
} from './PdfLibExistingTextVisualClearance';
import { applyReconstructedExistingTextReplacementToDocument } from './PdfLibExistingTextReconstruction';
import { pdfLib } from '@/core/pdf/lazyPdfLib';

const REVISION =
  'sha256:visual-clearance-test';
const PAGE_ID =
  'stable-page-1';

describe('embedded fonts for existing-text reconstruction', () => {
  it('proves clearance with the chosen face and embeds it in the edited page', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const file = url.split('/').at(-1)?.split('?')[0];
      const bytes = await readFile(new NodeURL('../../core/pdf-fonts/assets/ibm-plex/' + file, import.meta.url));
      return new Response(Uint8Array.from(bytes));
    });
    try {
      const data = await fixture();
      const input = {
        ...data, pdfBytes: data.bytes, currentRevisionId: REVISION,
        intent: { ...data.intent, styleOverride: { fontFamily: 'IBMPlexMono' as const, bold: true } },
      };
      const clearance = await analyzeExistingTextVisualClearance(input);
      expect(clearance.status).toBe('proved');
      if (clearance.status !== 'proved') return;
      expect(clearance.proof.replacementBoundsPt.width).toBeCloseTo(36, 1);

      const document = await PDFDocument.load(data.bytes);
      const result = await applyReconstructedExistingTextReplacementToDocument(document, await pdfLib(), input);
      expect(result.baseFont).toContain('IBMPlexMono-Bold');
      const saved = await PDFDocument.load(await document.save());
      const fonts = saved.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
      expect(fonts.keys().some((key) =>
        fonts.lookup(key, PDFDict).get(PDFName.of('BaseFont'))?.toString().includes('IBMPlexMono-Bold'))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

async function fixture(
  options: {
    background?: boolean;
    streams?: string[];
  } = {},
) {
  const document =
    await PDFDocument.create();
  const metricFont =
    await document.embedFont(
      StandardFonts.Helvetica,
    );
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

  const background =
    options.background === false
      ? ''
      : '1 1 1 rg 0 0 612 792 re f ';
  const contentSource =
    `${background}0 0 0 rg BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET`;
  const refs = (options.streams ?? [contentSource]).map((source) =>
    document.context.register(document.context.flateStream(source)),
  );
  page.node.set(PDFName.of('Contents'), refs.length === 1 ? refs[0] : document.context.obj(refs));

  const bytes =
    new Uint8Array(
      await document.save(),
    );
  const span =
    buildExistingTextSpan(
      {
        revisionId: REVISION,
        pageId: PAGE_ID,
        pageIndex: 0,
      },
      {
        sourceIndex: 0,
        text: 'Hello',
        transform: [
          12,
          0,
          0,
          12,
          72,
          700,
        ],
        width:
          metricFont.widthOfTextAtSize(
            'Hello',
            12,
          ),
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
      'World',
    );
  const content =
    await readExistingTextPageContentStreams(
      bytes,
      0,
    );
  const match =
    matchExistingTextSpanToContentStream({
      span,
      content,
    });
  if (match.status !== 'matched') {
    throw new Error(
      `Expected simple text provenance: ${match.reason}`,
    );
  }

  return {
    bytes,
    span,
    intent,
    provenance:
      match.provenance,
  };
}

const MULTI_STREAM_PAGE = [
  'q\n',
  '1 1 1 rg\n',
  '0 0 612 792 re f\n',
  'Q q\n',
  '0.2 0.4 0.6 rg BT /F1 12 Tf 1 0 0 1 72 700 Tm\n',
  '(Hello) Tj ET\n',
  'Q\n',
  'q Q\n',
];

describe('PdfLibExistingTextVisualClearance', () => {
  it('proves revision-bound visual clearance for a simple native overflow without mutating input bytes', async () => {
    const input =
      await fixture();
    const before =
      input.bytes.slice();

    const result =
      await analyzeExistingTextVisualClearance({
        pdfBytes: input.bytes,
        currentRevisionId:
          REVISION,
        span: input.span,
        intent: input.intent,
        provenance:
          input.provenance,
      });

    expect(result).toMatchObject({
      status: 'proved',
      nativeFit: {
        status: 'overflows',
        sourceText: 'Hello',
        replacementText:
          'World',
      },
      evidence: {
        schemaVersion: 1,
        sourceRevisionId:
          REVISION,
        pageId: PAGE_ID,
        spanId:
          input.span.id,
        sourceCoverage:
          'proved',
        background: {
          kind: 'solid',
          colorHex:
            '#ffffff',
        },
        foreignPaintIntersections:
          0,
      },
      proof: {
        proofMode:
          'single-stream-solid-background-target-text-only',
        backgroundColorHex:
          '#ffffff',
        targetTextColorHex:
          '#000000',
        foreignPaintIntersections:
          0,
      },
    });
    expect(input.bytes)
      .toEqual(before);
  });

  it('keeps the proved clearance at least as wide as the natural redraw when observed metrics scale below one', async () => {
    const input =
      await fixture();
    const narrowerObservedSpan = {
      ...input.span,
      advanceWidthPt:
        input.span
          .advanceWidthPt
        * 0.8,
    };
    const intent =
      createExistingTextEditIntent(
        narrowerObservedSpan,
        'World',
      );

    const result =
      await analyzeExistingTextVisualClearance({
        pdfBytes: input.bytes,
        currentRevisionId:
          REVISION,
        span:
          narrowerObservedSpan,
        intent,
        provenance:
          input.provenance,
      });

    if (result.status !== 'proved') {
      throw new Error(
        'Expected conservative visual clearance proof',
      );
    }

    const nativeFit = result.nativeFit;
    expect(nativeFit.status).toBe('overflows');
    if (nativeFit.status !== 'overflows') {
      throw new Error('Expected overflows fit');
    }

    expect(
      nativeFit
        .observedToMetricScale,
    ).toBeLessThan(1);
    expect(
      result.proof
        .replacementBoundsPt
        .width,
    ).toBeGreaterThanOrEqual(
      nativeFit
        .measuredReplacementWidthPt,
    );
  });

  it('feeds proved clearance directly into the future-overlay eligibility policy', async () => {
    const input =
      await fixture();
    const result =
      await analyzeExistingTextVisualClearance({
        pdfBytes: input.bytes,
        currentRevisionId:
          REVISION,
        span: input.span,
        intent: input.intent,
        provenance:
          input.provenance,
      });
    if (result.status !== 'proved') {
      throw new Error(
        'Expected visual clearance proof',
      );
    }

    expect(
      assessExistingTextEditPolicy({
        span: input.span,
        intent: input.intent,
        nativeFit:
          result.nativeFit,
        fallbackEvidence:
          result.evidence,
      }),
    ).toMatchObject({
      mode:
        'future-reconstructed-overlay-candidate',
    });
  });

  it('does not claim generic reconstructed candidates without exact source-paint provenance', async () => {
    const input =
      await fixture();
    const reconstructedSpan =
      buildExistingTextSpan(
        {
          revisionId: REVISION,
          pageId: PAGE_ID,
          pageIndex: 0,
        },
        {
          sourceIndex: 0,
          text: 'Hello',
          transform: [
            12,
            0,
            0,
            12,
            72,
            700,
          ],
          width:
            input.span
              .advanceWidthPt,
          height: 12,
          direction: 'ltr',
          hasEol: false,
        },
      );
    const reconstructedIntent =
      createExistingTextEditIntent(
        reconstructedSpan,
        'World',
      );

    const result =
      await analyzeExistingTextVisualClearance({
        pdfBytes: input.bytes,
        currentRevisionId:
          REVISION,
        span:
          reconstructedSpan,
        intent:
          reconstructedIntent,
        provenance:
          input.provenance,
      });

    expect(result).toMatchObject({
      status: 'unproved',
      reasons: [
        'SPAN_NOT_NATIVE_REPLACEMENT_CANDIDATE',
      ],
    });
  });

  it('does not produce evidence without an explicit solid background paint', async () => {
    const input =
      await fixture({
        background: false,
      });

    const result =
      await analyzeExistingTextVisualClearance({
        pdfBytes: input.bytes,
        currentRevisionId:
          REVISION,
        span: input.span,
        intent: input.intent,
        provenance:
          input.provenance,
      });

    expect(result).toMatchObject({
      status: 'unproved',
      reasons: [
        'BACKGROUND_MISSING',
      ],
      nativeFit: {
        status: 'overflows',
      },
    });
  });

  it('proves clearance across eight ordered streams and retains the exact target stream', async () => {
    const input = await fixture({ streams: MULTI_STREAM_PAGE });

    const result =
      await analyzeExistingTextVisualClearance({
        pdfBytes: input.bytes,
        currentRevisionId:
          REVISION,
        span: input.span,
        intent: input.intent,
        provenance:
          input.provenance,
      });

    expect(result).toMatchObject({
      status: 'proved',
      proof: {
        proofMode: 'ordered-streams-solid-background-target-text-only',
        streamIndex: 5,
        streamRef: input.provenance.streamRef,
        targetOperatorIndex: 1,
        backgroundPaintOperatorIndex: 4,
        backgroundColorHex: '#ffffff',
        targetTextColorHex: '#336699',
      },
    });
  });

  it('rejects foreign paint after the exact target in a later stream', async () => {
    const input = await fixture({
      streams: [...MULTI_STREAM_PAGE.slice(0, -1), '60 690 100 35 re S\n'],
    });
    const result = await analyzeExistingTextVisualClearance({
      pdfBytes: input.bytes,
      currentRevisionId: REVISION,
      span: input.span,
      intent: input.intent,
      provenance: input.provenance,
    });
    expect(result).toMatchObject({ status: 'unproved', reasons: ['FOREIGN_PAINT_OPERATOR'] });
  });

  it('rewrites only the target stream when a fitting native edit shares text state across streams', async () => {
    const sources = [...MULTI_STREAM_PAGE.slice(0, -1), '60 690 100 35 re S\n'];
    const input = await fixture({
      streams: sources,
    });
    const { evaluateExistingTextUiCapability } = await import('./PdfLibExistingTextUiEvaluation');
    const result = await evaluateExistingTextUiCapability({
      pdfBytes: input.bytes,
      currentRevisionId: REVISION,
      span: input.span,
      replacementText: 'Hi',
    });
    expect(result).toMatchObject({ status: 'native', provenance: { streamIndex: 5 } });
    if (result.status !== 'native') throw new Error('Expected native capability');

    const { replaceSimpleExistingTextTj } = await import('./PdfLibExistingTextReplacement');
    const written = await replaceSimpleExistingTextTj({
      pdfBytes: input.bytes,
      currentRevisionId: REVISION,
      span: input.span,
      intent: result.intent,
      provenance: result.provenance,
    });
    const decoded = await readExistingTextPageContentStreams(written.pdfBytes, 0);
    const decoder = new TextDecoder();
    const actual = decoded.streams.map((stream) => decoder.decode(stream.decodedBytes));
    expect(actual).toEqual(sources.map((source, index) => index === 5 ? source.replace('(Hello)', '(Hi)') : source));
  });

  it('rejects stale revision identity before PDF analysis', async () => {
    const input =
      await fixture();

    const result =
      await analyzeExistingTextVisualClearance({
        pdfBytes: input.bytes,
        currentRevisionId:
          'sha256:stale',
        span: input.span,
        intent: input.intent,
        provenance:
          input.provenance,
      });

    expect(result).toMatchObject({
      status: 'unproved',
      reasons: [
        'STALE_EDIT_INTENT',
      ],
    });
  });

  it('does not produce fallback evidence when the replacement already fits natively', async () => {
    const input =
      await fixture();
    const fittingIntent =
      createExistingTextEditIntent(
        input.span,
        'Hi',
      );

    const result =
      await analyzeExistingTextVisualClearance({
        pdfBytes: input.bytes,
        currentRevisionId:
          REVISION,
        span: input.span,
        intent: fittingIntent,
        provenance:
          input.provenance,
      });

    expect(result).toMatchObject({
      status: 'unproved',
      reasons: [
        'NATIVE_OVERFLOW_FIT_REQUIRED',
      ],
      nativeFit: {
        status: 'fits',
      },
    });
  });
});
