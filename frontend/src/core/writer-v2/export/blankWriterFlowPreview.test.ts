import { describe, expect, it } from 'vitest';
import { createBlankWriterDocumentMeta } from '../writerDocumentMode';
import type { WriterElementV2 } from '../types';
import { planBlankWriterFlow } from './flattenedPdfExport';
import { prepareBlankWriterFlowPreview } from './blankWriterFlowPreview';
import { PDFDocument } from 'pdf-lib';

const text = (value: string, style = '') => ({ type: 'text', text: value, format: 0, style, version: 1 });
const paragraph = (...children: unknown[]) => ({ type: 'paragraph', children, version: 1 });
function story(id: string, nodes: unknown[]): WriterElementV2 {
  return {
    id, documentFingerprint: 'flow-test', type: 'richTextBox', pageIndex: 0,
    rect: { x: 35, y: 610, width: 330, height: 75 },
    style: { padding: 7, zIndex: 1 },
    editorStateJson: JSON.stringify({ root: { type: 'root', children: nodes } }),
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', hidden: false, locked: false,
    flowToPages: true,
  };
}
const sample = Array.from({ length: 300 }, (_, i) => 'TOKEN' + (i + 1));
const planText = (plan: Awaited<ReturnType<typeof planBlankWriterFlow>>) => plan!.fragments.flatMap(frame =>
  frame.parts.flatMap(({ slice }) => slice.lines.slice(slice.start, slice.end)
    .flatMap(line => line.words.map(word => word.text)))).join(' ').match(/TOKEN\d+/g);

describe('blank Writer text flow uses rendered line metrics', () => {
  it('keeps repeated rich text and numbering intact through pagination', async () => {
    const meta = createBlankWriterDocumentMeta();
    const s = story('list', [{
      type: 'list', listType: 'number', start: 4, children: [
        { type: 'listitem', children: [text(sample.join(' '), 'background-color:#ffff00')] },
        { type: 'listitem', children: [text('END OF LIST')] },
      ],
    }]);
    const plan = await planBlankWriterFlow(meta, [s]);
    expect(plan!.pageCount).toBeGreaterThan(1);
    expect(planText(plan)).toEqual(sample);
    const ranges = plan!.fragments.flatMap(frame => frame.parts);
    const numbered = ranges.filter(part => part.block.type === 'list' && part.slice.start === 0);
    expect(numbered.map(({ block }) => block.type === 'list' ? block.start : null)).toEqual([4, 5]);
    const words = ranges.flatMap(({ slice }) => slice.lines.slice(slice.start, slice.end).flatMap(line => line.words));
    expect(words.find(word => word.text === 'TOKEN299')?.style.backgroundColor).toBe('#ffff00');
    const preview = await prepareBlankWriterFlowPreview(meta, [s]);
    expect((await PDFDocument.load(preview!.bytes)).getPageCount()).toBe(plan!.pageCount);
  });

  it('recomputes pagination after page height changes, without rewriting the source', async () => {
    const a4 = createBlankWriterDocumentMeta();
    const landscape = { ...a4, pageSetup: { ...a4.pageSetup, preset: 'Custom' as const, width: 841.89, height: 595.28 } };
    const long = Array.from({ length: 600 }, (_, i) => 'TOKEN' + (i + 1));
    const a = story('long', [paragraph(text(long.join(' ')))]);
    const wide = { ...a, rect: { ...a.rect, y: 440 } };
    const portrait = await planBlankWriterFlow(a4, [wide]);
    const shorter = await planBlankWriterFlow(landscape, [wide]);
    expect(shorter!.pageCount).toBeGreaterThan(portrait!.pageCount);
    expect(shorter!.fragments[1].parts[0].slice.end).toBeLessThan(portrait!.fragments[1].parts[0].slice.end);
    expect(planText(shorter)).toEqual(long);
    expect(planText(portrait)).toEqual(long);
    expect(a4.pageCount).toBe(1);
  });

  it('starts at the last authored page and never allocates onto earlier authored pages', async () => {
    const meta = { ...createBlankWriterDocumentMeta(), pageCount: 2 };
    const rooted = { ...story('story', [paragraph(text(sample.join(' ')))]), pageIndex: 1 };
    const plan = await planBlankWriterFlow(meta, [rooted]);
    expect(plan!.fragments[0].pageIndex).toBe(1);
    expect(plan!.pageCount).toBeGreaterThan(meta.pageCount);
    await expect(planBlankWriterFlow(meta, [{ ...rooted, pageIndex: 0 }])).rejects.toThrow(/last manual page/);
    await expect(planBlankWriterFlow({ ...meta, mode: 'pdfOverlay' }, [rooted])).rejects.toThrow(/Existing PDF pages are unchanged/);
    expect(meta.pageCount).toBe(2);
  });

  it('keeps a separate, non-flowing box unmodified and rejects tables without consuming text', async () => {
    const meta = createBlankWriterDocumentMeta();
    const separate = { ...story('separate', [paragraph(text('unchanged'))]), flowToPages: false };
    const active = story('active', [paragraph(text(sample.join(' ')))]);
    const raw = JSON.stringify(separate);
    expect((await planBlankWriterFlow(meta, [separate, active]))?.story).toBe(active);
    expect(JSON.stringify(separate)).toBe(raw);
    const table = story('table', [{ type: 'table', children: [{ type: 'tablerow', children: [
      { type: 'tablecell', children: [paragraph(text('keep table'))] },
    ] }] }]);
    await expect(planBlankWriterFlow(meta, [table])).rejects.toThrow(/separate box/);
    expect(table.editorStateJson).toContain('keep table');
  });
});
