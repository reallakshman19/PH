import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { readExistingTextPageContentStreams } from './PdfLibExistingTextContentStreams';
import { listNativeTextSourceItems, nativeTextSourceKey } from '@/core/existing-text/nativeTextSourceCatalog';
import { buildExistingTextSpan } from '@/core/existing-text/model';
import { resolveIndependentTextShow, resolveIndependentTextRow } from '@/core/existing-text/independentTextShow';
import { matchExistingTextSpanToContentStream } from '@/core/existing-text/provenanceMatcher';

const context = { revisionId: 'test-revision', pageId: 'page-one', pageIndex: 0 };

async function createSourceFixture() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  // Real PDF content: identical text, identical geometry, different operators.
  page.drawText('TAG', { x: 72, y: 700, size: 12, font });
  page.drawText('TAG', { x: 72, y: 700, size: 12, font });
  // Same text with a different size, also on the same baseline.
  page.drawText('TAG', { x: 150, y: 700, size: 8, font });
  const content = await readExistingTextPageContentStreams(await pdf.save(), 0);
  const items = listNativeTextSourceItems(content, context);
  return { content, items, spans: items.map(item => buildExistingTextSpan(context, item)) };
}

describe('native text physical source ownership', () => {
  it('enumerates every source show and distinguishes coincident equal text', async () => {
    const { content, items, spans } = await createSourceFixture();
    expect(items.map(item => item.text)).toEqual(['TAG', 'TAG', 'TAG']);
    expect(new Set(items.map(item => nativeTextSourceKey(item.nativeSource!))).size).toBe(3);
    expect(new Set(spans.map(span => span.id)).size).toBe(3);
    expect(spans[0].transform).toEqual(spans[1].transform);
    expect(spans[0].fontSizePt).not.toBe(spans[2].fontSizePt);
    const legacy = { ...spans[0], nativeSource: undefined };
    expect(resolveIndependentTextShow(content, legacy)).toHaveProperty('reason');
    for (const span of spans) {
      const match = matchExistingTextSpanToContentStream({ content, span });
      expect(match).toMatchObject({ status: 'matched', provenance: {
        streamIndex: span.nativeSource!.streamIndex,
        operatorIndex: span.nativeSource!.operatorIndex,
      } });
      expect(resolveIndependentTextRow(content, span)).toMatchObject({
        fragments: [{ show: { provenance: { operatorIndex: span.nativeSource!.operatorIndex } },
          range: { start: 0, end: 3 } }],
      });
    }
  });

  it('does not substitute an equal-looking source after identity drift', async () => {
    const { content, spans } = await createSourceFixture();
    const span = spans[0];
    const source = span.nativeSource!;
    const changes = [
      { ...source, revisionId: 'other' },
      { ...source, pageId: 'other' },
      { ...source, pageIndex: 1 },
      { ...source, operatorStart: source.operatorStart + 1 },
      { ...source, operatorIndex: source.operatorIndex + 1 },
    ];
    for (const nativeSource of changes) {
      const stale = { ...span, nativeSource };
      expect(resolveIndependentTextShow(content, stale)).toHaveProperty('reason');
      expect(resolveIndependentTextRow(content, stale)).toHaveProperty('reason');
      expect(matchExistingTextSpanToContentStream({ content, span: stale })).toHaveProperty('status', 'unmapped');
    }
  });
});
