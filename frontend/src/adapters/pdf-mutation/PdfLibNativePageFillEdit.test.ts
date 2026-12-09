import * as lib from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { editNativePageFill, readNativePageFills } from './PdfLibNativePageFillEdit';
import { readExistingTextPageContentStreams } from '../pdf-text/PdfLibExistingTextContentStreams';
import { nativeFillHex, type NativePageFillEdit } from '@/core/pdf-content-stream/nativePageFills';

const context = { revisionId: 'revision-one', pageId: 'page-one', pageIndex: 0 };
const fills = [
  '1 1 0 rg\n20 30 m 100 30 l 100 42 l 20 42 l h f',
  '20 60 100 12 re f',
  '20 90 120 12 re f*',
  '20 120 m 160 120 l 160 132 l 20 132 l h F',
];
const body = 'q\n' + fills.join('\n') + '\nQ\n';
const sibling = { ...context, pageId: 'page-two', pageIndex: 1 };
const edits: NativePageFillEdit[] = [
  { kind: 'recolor', color: '#00ffff' }, { kind: 'recolor', color: '#ff00ff' },
  { kind: 'recolor', color: '#123456' }, { kind: 'move', dx: 12, dy: 6 },
  { kind: 'move', dx: -7, dy: 9 }, { kind: 'move', dx: 4, dy: -8 }, { kind: 'remove' },
];
async function fixture() {
  const doc = await lib.PDFDocument.create();
  const page = doc.addPage([300, 300]), shared = doc.addPage([300, 300]);
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  page.drawText('Original text', { x: 20, y: 35, size: 8, font });
  const key = lib.PDFName.of('Contents');
  const text = page.node.lookup(key, lib.PDFArray).asArray();
  const ref = doc.context.register(doc.context.flateStream(body));
  page.node.set(key, doc.context.obj([ref, ...text]));
  shared.node.set(key, ref);
  return doc.save();
}

describe('native page fill ownership', () => {
  for (const [index] of fills.entries()) for (const edit of edits) {
    it(`occurrence ${index + 1}: ${JSON.stringify(edit)} preserves other page content`, async () => {
      const bytes = await fixture();
      const before = await readNativePageFills(bytes, context);
      expect(before).toHaveLength(4);
      const result = await editNativePageFill(bytes, context, before[index], edit);
      const after = await readNativePageFills(result, context);
      const oldContent = await readExistingTextPageContentStreams(bytes, 0);
      const newContent = await readExistingTextPageContentStreams(result, 0);
      expect(Array.from(newContent.streams[1].decodedBytes)).toEqual(Array.from(oldContent.streams[1].decodedBytes));
      const otherBefore = await readExistingTextPageContentStreams(bytes, 1);
      const otherAfter = await readExistingTextPageContentStreams(result, 1);
      expect(Array.from(otherAfter.streams[0].decodedBytes)).toEqual(Array.from(otherBefore.streams[0].decodedBytes));
      const descriptor = (f: typeof before[number]) => ({ bounds: f.bounds, color: nativeFillHex(f.fillRgb) });
      const expected = before.map(descriptor);
      if (edit.kind === 'remove') expected.splice(index, 1);
      if (edit.kind === 'recolor') expected[index].color = edit.color;
      if (edit.kind === 'move') {
        const b = expected[index].bounds;
        expected[index].bounds = { left:b.left+edit.dx, right:b.right+edit.dx, bottom:b.bottom+edit.dy, top:b.top+edit.dy };
      }
      expect(after.map(descriptor)).toEqual(expected);
      expect((await readNativePageFills(result, sibling)).map(descriptor)).toEqual(before.map(descriptor));
      const reopened = await lib.PDFDocument.load(result);
      expect(reopened.getPageCount()).toBe(2);
      const original = await lib.PDFDocument.load(bytes);
      const count = (doc: lib.PDFDocument) => doc.getPage(0).node.lookupMaybe(lib.PDFName.of('Annots'), lib.PDFArray)?.size() ?? 0;
      expect(count(original)).toBe(0);
      expect(count(reopened)).toBe(count(original));
    });
  }

  it('rejects a substituted occurrence, stale revision, forged offsets, invalid color and nonfinite move', async () => {
    const bytes = await fixture();
    const [first, second] = await readNativePageFills(bytes, context);
    await expect(editNativePageFill(bytes, context, { ...first, id: second.id }, { kind: 'remove' })).rejects.toThrow(/identity/);
    await expect(editNativePageFill(bytes, { ...context, revisionId: 'later' }, first, { kind: 'remove' })).rejects.toThrow(/source/);
    await expect(editNativePageFill(bytes, context, { ...first, start: first.start + 1 }, { kind: 'remove' })).rejects.toThrow(/identity/);
    await expect(editNativePageFill(bytes, context, first, { kind: 'recolor', color: 'bad' })).rejects.toThrow(/RGB/);
    await expect(editNativePageFill(bytes, context, first, { kind: 'move', dx: Infinity, dy: 0 })).rejects.toThrow(/translation/);
  });

  it('does not mistake clipping paths, compound fills or outlines for independent filled rectangles', async () => {
    const doc = await lib.PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const stream = doc.context.register(doc.context.flateStream(
      'q 0 0 200 200 re W n 1 1 0 rg 20 30 80 12 re S 20 60 80 12 re 30 63 10 4 re f* 20 90 80 12 re f Q'));
    page.node.set(lib.PDFName.of('Contents'), stream);
    expect(await readNativePageFills(await doc.save(), context)).toHaveLength(1);
  });
});
