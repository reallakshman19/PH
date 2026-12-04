import {
  describe,
  expect,
  it,
} from 'vitest';
import {
  buildExistingTextSpan,
} from '../model';
import {
  matchExistingTextSpanToContentStream,
} from '../provenanceMatcher';
import type {
  ExistingTextContentStreamReadResult,
} from '../provenanceTypes';

function bytes(
  source: string,
): Uint8Array {
  return Uint8Array.from(
    Array.from(
      source,
      (character) =>
        character.charCodeAt(0),
    ),
  );
}

const span =
  buildExistingTextSpan(
    {
      revisionId:
        'sha256:revision-a',
      pageId: 'page-a',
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
      width: 30,
      height: 12,
      fontName: 'g_d0_f1',
      direction: 'ltr',
      hasEol: false,
    },
  );

function content(
  streams: string[],
): ExistingTextContentStreamReadResult {
  return {
    pageIndex: 0,
    complete: true,
    streams: streams.map(
      (source, streamIndex) => ({
        streamIndex,
        streamRef:
          `${streamIndex + 7} 0 R`,
        decodedBytes:
          bytes(source),
      }),
    ),
    diagnostics: [],
  };
}

describe('existing-text provenance matcher', () => {
  it('maps a native candidate to one exact simple operator', () => {
    const result =
      matchExistingTextSpanToContentStream({
        span,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm <48656C6C6F> Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'matched',
        spanId: span.id,
        provenance: {
          operator: 'Tj',
          decodedText: 'Hello',
          fontSizePt: 12,
          textMatrix: [
            1,
            0,
            0,
            1,
            72,
            700,
          ],
        },
      });
  });

  it('maps a native candidate to one exact single-string TJ array operator', () => {
    const result =
      matchExistingTextSpanToContentStream({
        span,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm [(Hello)] TJ ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'matched',
        spanId: span.id,
        provenance: {
          operator: 'TJ',
          decodedText: 'Hello',
          fontSizePt: 12,
          textMatrix: [
            1,
            0,
            0,
            1,
            72,
            700,
          ],
        },
      });
  });

  it('detects ambiguity between Tj and TJ candidates matching the same span', () => {
    const result =
      matchExistingTextSpanToContentStream({
        span,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET',
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm [(Hello)] TJ ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'unmapped',
        reason:
          'AMBIGUOUS_SIMPLE_TEXT_OPERATOR_MATCH',
        candidateCount: 2,
      });
  });

  it('does not map incomplete stream sets', () => {
    const result =
      matchExistingTextSpanToContentStream({
        span,
        content: {
          pageIndex: 0,
          complete: false,
          streams: [],
          diagnostics: [{
            streamIndex: 0,
            streamRef: '7 0 R',
            code:
              'CONTENT_STREAM_DECODE_FAILED',
            message:
              'decode failed',
          }],
        },
      });

    expect(result)
      .toMatchObject({
        status: 'unmapped',
        reason:
          'INCOMPLETE_CONTENT_STREAM_SET',
      });
  });

  it('rejects ambiguous matches across streams', () => {
    const simple =
      'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET';
    const result =
      matchExistingTextSpanToContentStream({
        span,
        content: content([
          simple,
          simple,
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'unmapped',
        reason:
          'AMBIGUOUS_SIMPLE_TEXT_OPERATOR_MATCH',
        candidateCount: 2,
      });
  });

  it('requires text, font size and origin agreement', () => {
    const result =
      matchExistingTextSpanToContentStream({
        span,
        content: content([
          'BT /F1 11 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET',
          'BT /F1 12 Tf 1 0 0 1 72 699 Tm (Hello) Tj ET',
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm (World) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'unmapped',
        reason:
          'NO_SIMPLE_TEXT_OPERATOR_MATCH',
      });
  });

  it('matches nonuniform scale only when the source has the same transform', () => {
    const stretched =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:revision-a',
          pageId: 'page-a',
          pageIndex: 0,
        },
        {
          sourceIndex: 1,
          text: 'Hello',
          transform: [
            10,
            0,
            0,
            12,
            72,
            700,
          ],
          width: 30,
          height: 12,
          fontName: 'g_d0_f1',
          direction: 'ltr',
          hasEol: false,
        },
      );

    expect(
      stretched.editability,
    ).toBe(
      'native-replacement-candidate',
    );

    const result =
      matchExistingTextSpanToContentStream({
        span: stretched,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'unmapped',
        reason:
          'NO_SIMPLE_TEXT_OPERATOR_MATCH',
      });
    const matching = matchExistingTextSpanToContentStream({
      span: stretched,
      content: content(['BT /F1 12 Tf 1 0 0 1 72 700 Tm 83.333333 Tz (Hello) Tj ET']),
    });
    expect(matching).toMatchObject({ status: 'matched', provenance: { decodedText: 'Hello' } });
  });

  it('maps a native candidate positioned by Tm followed by Td to Tj', () => {
    const spanTd =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:revision-a',
          pageId: 'page-a',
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
            82,
            680,
          ],
          width: 30,
          height: 12,
          fontName: 'g_d0_f1',
          direction: 'ltr',
          hasEol: false,
        },
      );

    const result =
      matchExistingTextSpanToContentStream({
        span: spanTd,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm 10 -20 Td (Hello) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'matched',
        spanId: spanTd.id,
        provenance: {
          operator: 'Tj',
          decodedText: 'Hello',
          fontSizePt: 12,
          textMatrix: [
            1,
            0,
            0,
            1,
            82,
            680,
          ],
        },
      });
  });

  it('maps a native candidate positioned by Tm followed by Td to single-string TJ', () => {
    const spanTd =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:revision-a',
          pageId: 'page-a',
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
            82,
            680,
          ],
          width: 30,
          height: 12,
          fontName: 'g_d0_f1',
          direction: 'ltr',
          hasEol: false,
        },
      );

    const result =
      matchExistingTextSpanToContentStream({
        span: spanTd,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm 10 -20 Td [(Hello)] TJ ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'matched',
        spanId: spanTd.id,
        provenance: {
          operator: 'TJ',
          decodedText: 'Hello',
          fontSizePt: 12,
          textMatrix: [
            1,
            0,
            0,
            1,
            82,
            680,
          ],
        },
      });
  });

  it('maps text positioned by Td following a previous text show', () => {
    const spanTd =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:revision-a',
          pageId: 'page-a',
          pageIndex: 0,
        },
        {
          sourceIndex: 1,
          text: 'Hello',
          transform: [
            12,
            0,
            0,
            12,
            82,
            680,
          ],
          width: 30,
          height: 12,
          fontName: 'g_d0_f1',
          direction: 'ltr',
          hasEol: false,
        },
      );

    const result =
      matchExistingTextSpanToContentStream({
        span: spanTd,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Prefix) Tj 10 -20 Td (Hello) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'matched',
        spanId: spanTd.id,
        provenance: {
          operator: 'Tj',
          decodedText: 'Hello',
          fontSizePt: 12,
          textMatrix: [
            1,
            0,
            0,
            1,
            82,
            680,
          ],
        },
      });
  });

  it('maps text positioned by repeated cumulative Td translations', () => {
    const spanTd =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:revision-a',
          pageId: 'page-a',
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
            82,
            680,
          ],
          width: 30,
          height: 12,
          fontName: 'g_d0_f1',
          direction: 'ltr',
          hasEol: false,
        },
      );

    const result =
      matchExistingTextSpanToContentStream({
        span: spanTd,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm 5 -10 Td 5 -10 Td (Hello) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'matched',
        spanId: spanTd.id,
        provenance: {
          operator: 'Tj',
          decodedText: 'Hello',
          fontSizePt: 12,
          textMatrix: [
            1,
            0,
            0,
            1,
            82,
            680,
          ],
        },
      });
  });

  it('rejects match when final origin after Td does not agree with span origin', () => {
    const result =
      matchExistingTextSpanToContentStream({
        span,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm 10 -20 Td (Hello) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'unmapped',
        reason:
          'NO_SIMPLE_TEXT_OPERATOR_MATCH',
      });
  });

  it('detects ambiguity when multiple Td candidates match the same span', () => {
    const spanTd =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:revision-a',
          pageId: 'page-a',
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
            82,
            680,
          ],
          width: 30,
          height: 12,
          fontName: 'g_d0_f1',
          direction: 'ltr',
          hasEol: false,
        },
      );

    const result =
      matchExistingTextSpanToContentStream({
        span: spanTd,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm 10 -20 Td (Hello) Tj ET',
          'BT /F1 12 Tf 1 0 0 1 80 690 Tm 2 -10 Td (Hello) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'unmapped',
        reason:
          'AMBIGUOUS_SIMPLE_TEXT_OPERATOR_MATCH',
        candidateCount: 2,
      });
  });

  it('maps a native candidate positioned by Tm followed by TD to Tj', () => {
    const spanTd =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:revision-a',
          pageId: 'page-a',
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
            82,
            680,
          ],
          width: 30,
          height: 12,
          fontName: 'g_d0_f1',
          direction: 'ltr',
          hasEol: false,
        },
      );

    const result =
      matchExistingTextSpanToContentStream({
        span: spanTd,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm 10 -20 TD (Hello) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'matched',
        spanId: spanTd.id,
        provenance: {
          operator: 'Tj',
          decodedText: 'Hello',
          fontSizePt: 12,
          textMatrix: [
            1,
            0,
            0,
            1,
            82,
            680,
          ],
        },
      });
  });

  it('maps a native candidate positioned by Tm followed by TD to single-string TJ', () => {
    const spanTd =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:revision-a',
          pageId: 'page-a',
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
            82,
            680,
          ],
          width: 30,
          height: 12,
          fontName: 'g_d0_f1',
          direction: 'ltr',
          hasEol: false,
        },
      );

    const result =
      matchExistingTextSpanToContentStream({
        span: spanTd,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm 10 -20 TD [(Hello)] TJ ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'matched',
        spanId: spanTd.id,
        provenance: {
          operator: 'TJ',
          decodedText: 'Hello',
          fontSizePt: 12,
          textMatrix: [
            1,
            0,
            0,
            1,
            82,
            680,
          ],
        },
      });
  });

  it('maps text positioned by TD following a previous text show', () => {
    const spanTd =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:revision-a',
          pageId: 'page-a',
          pageIndex: 0,
        },
        {
          sourceIndex: 1,
          text: 'Hello',
          transform: [
            12,
            0,
            0,
            12,
            82,
            680,
          ],
          width: 30,
          height: 12,
          fontName: 'g_d0_f1',
          direction: 'ltr',
          hasEol: false,
        },
      );

    const result =
      matchExistingTextSpanToContentStream({
        span: spanTd,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Prefix) Tj 10 -20 TD (Hello) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'matched',
        spanId: spanTd.id,
        provenance: {
          operator: 'Tj',
          decodedText: 'Hello',
          fontSizePt: 12,
          textMatrix: [
            1,
            0,
            0,
            1,
            82,
            680,
          ],
        },
      });
  });

  it('maps text positioned by TD followed by Td cumulative translations', () => {
    const spanTd =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:revision-a',
          pageId: 'page-a',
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
            87,
            670,
          ],
          width: 30,
          height: 12,
          fontName: 'g_d0_f1',
          direction: 'ltr',
          hasEol: false,
        },
      );

    const result =
      matchExistingTextSpanToContentStream({
        span: spanTd,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm 10 -20 TD 5 -10 Td (Hello) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'matched',
        spanId: spanTd.id,
        provenance: {
          operator: 'Tj',
          decodedText: 'Hello',
          fontSizePt: 12,
          textMatrix: [
            1,
            0,
            0,
            1,
            87,
            670,
          ],
        },
      });
  });

  it('rejects match when final origin after TD does not agree with span origin', () => {
    const result =
      matchExistingTextSpanToContentStream({
        span,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm 10 -20 TD (Hello) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'unmapped',
        reason:
          'NO_SIMPLE_TEXT_OPERATOR_MATCH',
      });
  });

  it('detects ambiguity when multiple TD candidates match the same span', () => {
    const spanTd =
      buildExistingTextSpan(
        {
          revisionId:
            'sha256:revision-a',
          pageId: 'page-a',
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
            82,
            680,
          ],
          width: 30,
          height: 12,
          fontName: 'g_d0_f1',
          direction: 'ltr',
          hasEol: false,
        },
      );

    const result =
      matchExistingTextSpanToContentStream({
        span: spanTd,
        content: content([
          'BT /F1 12 Tf 1 0 0 1 72 700 Tm 10 -20 TD (Hello) Tj ET',
          'BT /F1 12 Tf 1 0 0 1 80 690 Tm 2 -10 TD (Hello) Tj ET',
        ]),
      });

    expect(result)
      .toMatchObject({
        status: 'unmapped',
        reason:
          'AMBIGUOUS_SIMPLE_TEXT_OPERATOR_MATCH',
        candidateCount: 2,
      });
  });

  it('maps a candidate positioned by explicit TL and T* to Tj and bounded TJ', () => {
    const spanTStar = buildExistingTextSpan(
      {
        revisionId: 'sha256:revision-a',
        pageId: 'page-a',
        pageIndex: 0,
      },
      {
        sourceIndex: 0,
        text: 'Hello',
        transform: [12, 0, 0, 12, 72, 686],
        width: 30,
        height: 12,
        fontName: 'g_d0_f1',
        direction: 'ltr',
        hasEol: false,
      },
    );

    const resultTj = matchExistingTextSpanToContentStream({
      span: spanTStar,
      content: content([
        'BT /F1 12 Tf 1 0 0 1 72 700 Tm 14 TL T* (Hello) Tj ET',
      ]),
    });

    expect(resultTj).toMatchObject({
      status: 'matched',
      spanId: spanTStar.id,
      provenance: {
        operator: 'Tj',
        decodedText: 'Hello',
        fontSizePt: 12,
        textMatrix: [1, 0, 0, 1, 72, 686],
      },
    });

    const resultTJ = matchExistingTextSpanToContentStream({
      span: spanTStar,
      content: content([
        'BT /F1 12 Tf 1 0 0 1 72 700 Tm 14 TL T* [(Hello)] TJ ET',
      ]),
    });

    expect(resultTJ).toMatchObject({
      status: 'matched',
      spanId: spanTStar.id,
      provenance: {
        operator: 'TJ',
        decodedText: 'Hello',
        fontSizePt: 12,
        textMatrix: [1, 0, 0, 1, 72, 686],
      },
    });
  });

  it('maps a candidate positioned by T* consuming TD-established leading', () => {
    const spanSecond = buildExistingTextSpan(
      {
        revisionId: 'sha256:revision-a',
        pageId: 'page-a',
        pageIndex: 0,
      },
      {
        sourceIndex: 0,
        text: 'Second',
        transform: [12, 0, 0, 12, 72, 672],
        width: 30,
        height: 12,
        fontName: 'g_d0_f1',
        direction: 'ltr',
        hasEol: false,
      },
    );

    const result = matchExistingTextSpanToContentStream({
      span: spanSecond,
      content: content([
        'BT /F1 12 Tf 1 0 0 1 72 700 Tm 0 -14 TD (First) Tj T* (Second) Tj ET',
      ]),
    });

    expect(result).toMatchObject({
      status: 'matched',
      spanId: spanSecond.id,
      provenance: {
        operator: 'Tj',
        decodedText: 'Second',
        fontSizePt: 12,
        textMatrix: [1, 0, 0, 1, 72, 672],
      },
    });
  });

  it('rejects match when final origin after T* does not agree with span origin', () => {
    const result = matchExistingTextSpanToContentStream({
      span,
      content: content([
        'BT /F1 12 Tf 1 0 0 1 72 700 Tm 14 TL T* (Hello) Tj ET',
      ]),
    });

    expect(result).toMatchObject({
      status: 'unmapped',
      reason: 'NO_SIMPLE_TEXT_OPERATOR_MATCH',
    });
  });

  it('detects ambiguity when multiple T* candidates match the same span', () => {
    const spanTStar = buildExistingTextSpan(
      {
        revisionId: 'sha256:revision-a',
        pageId: 'page-a',
        pageIndex: 0,
      },
      {
        sourceIndex: 0,
        text: 'Hello',
        transform: [12, 0, 0, 12, 72, 686],
        width: 30,
        height: 12,
        fontName: 'g_d0_f1',
        direction: 'ltr',
        hasEol: false,
      },
    );

    const result = matchExistingTextSpanToContentStream({
      span: spanTStar,
      content: content([
        'BT /F1 12 Tf 1 0 0 1 72 700 Tm 14 TL T* (Hello) Tj ET',
        'BT /F1 12 Tf 1 0 0 1 72 706 Tm 20 TL T* (Hello) Tj ET',
      ]),
    });

    expect(result).toMatchObject({
      status: 'unmapped',
      reason: 'AMBIGUOUS_SIMPLE_TEXT_OPERATOR_MATCH',
      candidateCount: 2,
    });
  });

  it('matches span successfully across multi-stream page with split q and Q operators (ISO 32000-1 §7.8.2)', () => {
    // Stream 0 pushes graphics state (q)
    // Stream 1 pops graphics state (Q)
    // Previously failed with "stream 0: Unbalanced q/Q graphics-state operators."
    const result = matchExistingTextSpanToContentStream({
      span,
      content: content([
        'q 1 0 0 1 0 0 cm',
        'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET Q',
      ]),
    });

    expect(result.status).toBe('matched');
    if (result.status === 'matched') {
      expect(result.provenance.decodedText).toBe('Hello');
      expect(result.provenance.streamIndex).toBe(1);
    }
  });

  it('matches span successfully when page has unclosed q at EOF (ISO 32000-1 §8.4.1 page teardown)', () => {
    // PDF generator opened q at start of stream and omitted closing Q at EOF
    const result = matchExistingTextSpanToContentStream({
      span,
      content: content([
        'q BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET',
      ]),
    });

    expect(result.status).toBe('matched');
    if (result.status === 'matched') {
      expect(result.provenance.decodedText).toBe('Hello');
    }
  });
});
