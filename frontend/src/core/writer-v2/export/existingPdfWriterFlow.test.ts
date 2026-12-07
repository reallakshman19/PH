import { describe, expect, it } from 'vitest';
import { pdfLib } from '@/core/pdf/lazyPdfLib';
import { removeWriterElementsAnchoredToPageIds, normalizeWriterPageAnchors, rebindWriterElementsByPageIndex } from '../writerPageAnchor';
import type { PageGraph } from '@/core/pages/types';
import type { WriterElementV2, WriterPdfFlowSlot } from '../types';
import { allocateApprovedWriterFlowFrames, type FlowMeasuredBlock } from './writerFlowAllocator';
import { exportFlattenedWriterPdf, planExistingPdfWriterFlow,planExistingPdfWriterFlows } from './flattenedPdfExport';
import { flowDisplayMatrix, readPdfFlowPageBasis, transformFlowRect } from './pdfFlowPageBasis';

const basis = { x: 0, y: 0, width: 300, height: 250, rotation: 0, userUnit: 1 };
const rect = { x: 10, y: 20, width: 220, height: 150 };
const slot: WriterPdfFlowSlot = { pageId: 'second', pageIndex: 1, basis, rect };
const story: WriterElementV2 = { id: 'story', pageIndex: 0, pageId: 'first', rect,
  type: 'richNote', pdfFlowBasis: basis, pdfFlowSlots: [slot], documentFingerprint: 'doc',
  style: { zIndex: 1 }, createdAt: '', updatedAt: '', hidden: false, locked: false, plainText: 'Hello, World',
};
function graph(...ids: string[]): PageGraph {
  return { pages: ids.map((pageId, index) => ({ pageId, currentIndex: index, width: 300, height: 250, rotation: 0,
    originalPageNumber: index + 1, documentKey: 'doc' })) };
}
async function source() {
  const { PDFDocument } = await pdfLib();
  const doc = await PDFDocument.create();
  doc.addPage([300, 250]);
  doc.addPage([300, 250]);
  return doc;
}

describe('existing PDF flow and page authority', () => {
  it('re-resolves slots on reorder, rebinds valid saved indices, and never retargets a vanished or replaced page', () => {
    const moved = normalizeWriterPageAnchors([story], graph('first', 'unrelated', 'second'))[0];
    expect(moved.pdfFlowSlots?.[0]).toMatchObject({ pageId: 'second', pageIndex: 2 });
    const restored = rebindWriterElementsByPageIndex([moved], graph('first-fresh', 'other-fresh', 'second-fresh'));
    expect(restored[0].pdfFlowSlots?.[0]).toMatchObject({ pageId: 'second-fresh', pageIndex: 2 });
    const before = graph('first', 'second');
    // Replace Page deliberately retains the PageId. Consent still belongs to the old content.
    const [invalidated] = removeWriterElementsAnchoredToPageIds([story], before, before, ['second']);
    expect(invalidated).toMatchObject({ pageId: 'first', pdfFlowSlots: [{ pageId: '', pageIndex: -1 }] });
    expect(rebindWriterElementsByPageIndex([invalidated], before)[0].pdfFlowSlots?.[0].pageId).toBe('');
    const [deleted] = normalizeWriterPageAnchors([story], graph('first', 'unrelated'));
    expect(deleted.pdfFlowSlots?.[0].pageIndex).toBe(-1);
  });
  it('measures variable-height boxes, skips one that cannot hold a heading group, and reports unplaced lines exactly', () => {
    const mk = (kind: FlowMeasuredBlock['kind'], n: number): FlowMeasuredBlock => ({
      kind, before: 0, after: 0, lines: Array.from({ length: n }, () => ({ advance: 10, extent: 10 })),
    });
    const blocks = [mk('heading', 1), mk('paragraph', 6)];
    const limited = allocateApprovedWriterFlowFrames(blocks, [20, 34, 16]);
    expect(limited.frames.map(frame => frame.ranges)).toEqual([[], [
      { blockIndex: 0, startLine: 0, endLine: 1 }, { blockIndex: 1, startLine: 0, endLine: 2 },
    ], [{ blockIndex: 1, startLine: 2, endLine: 3 }]]);
    expect(limited.remainingLines).toBe(3);
    expect(allocateApprovedWriterFlowFrames(blocks, [20, 34, 16, 31]).remainingLines).toBe(0);
    const oversized = allocateApprovedWriterFlowFrames([mk('heading', 11)], [40, 50, 40]);
    expect(oversized.frames.map(frame => frame.ranges[0]?.endLine)).toEqual([4, 9, 11]);
    expect(oversized.remainingLines).toBe(0);
  });
  it('refuses stale geometry, out-of-bounds rectangles, or overlap with another Writer object', async () => {
    const doc = await source();
    const { degrees } = await pdfLib();
    const mutated = { ...story, pdfFlowSlots: [{ ...slot, rect: { ...rect, x: 200 } }] };
    await expect(planExistingPdfWriterFlow(doc, [mutated])).rejects.toThrow(/outside the page/);
    await expect(planExistingPdfWriterFlow(doc, [story, { ...story, id: 'other', pageIndex: 1, pdfFlowSlots: undefined }])).rejects.toThrow(/overlaps another Writer element/);
    doc.getPage(1).setRotation(degrees(180));
    await expect(planExistingPdfWriterFlow(doc, [story])).rejects.toThrow(/geometry changed/);
  });
  it('lays out independent editable stories and exports both actual text runs',async()=>{
    const doc=await source();
    const first={...story,id:'first-story',plainText:'FIRST SOURCE STORY',pdfFlowSlots:[],rect:{x:10,y:20,width:130,height:100},style:{...story.style,fontSize:12,padding:0}};
    const second={...first,id:'second-story',pageIndex:1,pageId:'second',plainText:'SECOND SOURCE STORY',style:{...first.style,zIndex:2}};
    const elements=[first,second],before=JSON.stringify(elements);
    const plans=await planExistingPdfWriterFlows(doc,elements);
    expect(plans.map(plan=>[plan.story.id,plan.fragments[0].pageIndex])).toEqual([['first-story',0],['second-story',1]]);
    const bytes=await doc.save();
    const output=await exportFlattenedWriterPdf({pdfBytes:bytes,elements});
    const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
    const pdf=await getDocument({data:Uint8Array.from(output.bytes),useSystemFonts:true}).promise;
    try{
      const read=async(index:number)=>(await (await pdf.getPage(index)).getTextContent()).items.flatMap(item=>'str' in item?[item.str]:[]).join(' ');
      expect(await read(1)).toContain('FIRST SOURCE STORY');
      expect(await read(2)).toContain('SECOND SOURCE STORY');
      expect(pdf.numPages).toBe(2);
      expect(JSON.stringify(elements)).toBe(before);
    }finally{await pdf.destroy();}
  });
  it('does not emit any partial file when finite slots run out', async () => {
    const doc = await source();
    const overflow = { ...story, plainText: Array.from({ length: 350 }, (_, i) => `item-${i}`).join(' ') };
    const plan = await planExistingPdfWriterFlow(doc, [overflow]);
    expect(plan?.remainingLines).toBeGreaterThan(0);
    await expect(exportFlattenedWriterPdf({ pdfBytes: await doc.save(), elements: [overflow] })).rejects.toThrow(/No pages were added/);
    expect(doc.getPageCount()).toBe(2);
  });
  it('preserves a full tight highlight and a three-digit list marker at zero padding', async () => {
    const doc = await source();
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const text = (value: string, style = '') => ({ type: 'text', text: value, format: 0, style });
    const stressed = { ...story, style: { ...story.style, padding: 0, fontSize: 24, borderWidth: 0 },
      rect: { x: 20, y: 180, width: 260, height: 33 },
      pdfFlowSlots: [{ ...slot, rect: { x: 35, y: 30, width: 260, height: 150 } }],
      editorStateJson: JSON.stringify({ root: { type: 'root', children: [
        { type: 'paragraph', style: 'line-height:24pt', children: [text('HIGHLIGHT', 'font-size:24pt;background-color:#ffff00')] },
        { type: 'list', listType: 'number', start: 123, children: [{ type: 'listitem', children: [text('MARKER')] }] },
      ] } }),
    };
    const output = await exportFlattenedWriterPdf({ pdfBytes: await doc.save(), elements: [stressed] });
    const pdf = await getDocument({ data: Uint8Array.from(output.bytes), useSystemFonts: true }).promise;
    try {
      const first = await pdf.getPage(1);
      const viewport = first.getViewport({ scale: 2 });
      const pixels = (pdf.canvasFactory as {
        create: (w: number, h: number) => { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };
      }).create(viewport.width, viewport.height);
      await first.render({ canvas: pixels.canvas, canvasContext: pixels.context, viewport }).promise;
      const rgba = pixels.context.getImageData(0, 0, viewport.width, viewport.height).data;
      const yellowRows: number[] = [];
      for (let y = 0; y < viewport.height; y++) {
        let count = 0;
        for (let x = 0; x < viewport.width; x++) {
          const pixel = 4 * (y * viewport.width + x);
          if (rgba[pixel] > 250 && rgba[pixel + 1] > 250 && rgba[pixel + 2] < 5) count++;
        }
        if (count > 8) yellowRows.push(y);
      }
      expect(yellowRows.length).toBeGreaterThanOrEqual(59);
      expect(yellowRows[0]).toBeGreaterThanOrEqual(74);
      expect(yellowRows.at(-1)).toBeLessThan(140);
      const continuation = await pdf.getPage(2);
      const items = (await continuation.getTextContent()).items.filter(item => 'str' in item).filter(item => item.str.trim());
      expect(items.map(item => item.str).join(' ')).toMatch(/123\.\s+MARKER/);
      expect(items[0].transform[4]).toBeCloseTo(35, 5);
    } finally { await pdf.destroy(); }
  });
  it('maps rotated, cropped and scaled PDF rectangles back to physical user space', async () => {
    const doc = await source();
    const { degrees, PDFName, PDFNumber } = await pdfLib();
    const page = doc.getPage(0);
    page.setCropBox(20, 30, 260, 180);
    page.setRotation(degrees(270));
    page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2));
    const geometry = await readPdfFlowPageBasis(page);
    expect(geometry).toEqual({ x: 20, y: 30, width: 360, height: 520, rotation: 270, userUnit: 2 });
    const physical = transformFlowRect({ x: 25, y: 30, width: 34, height: 82 }, flowDisplayMatrix(geometry));
    expect(physical).toEqual({ x: 35, y: 180.5, width: 41, height: 17 });
  });
});
