import { describe, expect, it, vi } from 'vitest';
import type { PDFPageProxy } from 'pdfjs-dist';
import { readPageTextItems } from './pageTextContentCache';
type TextContent = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;

const item = (str: string) => ({
  str, dir: 'ltr', transform: [1, 0, 0, 1, 0, 0], width: 60,
  height: 10, fontName: 'F1', hasEOL: false,
});
const chunk = (...text: string[]): TextContent => ({ items: text.map(item), styles: {}, lang: null });
function fixture() {
  let resolve!: (result: TextContent) => void;
  let reject!: (reason: Error) => void;
  const open = vi.fn(() => new Promise<TextContent>((ok, fail) => {
    resolve = ok;
    reject = fail;
  }));
  const page = { pageNumber: 1, getTextContent: open } as unknown as PDFPageProxy;
  return { page, open, resolve: (...text: string[]) => resolve(chunk(...text)), reject: (err: Error) => reject(err) };
}
const read = (page: PDFPageProxy, signal?: AbortSignal) => readPageTextItems(page, signal, 'test read');

describe('page text extraction cache', () => {
  it('shares a running worker read, retains source order, and reuses the result', async () => {
    const f = fixture();
    const controller = new AbortController();
    const cancelled = read(f.page, controller.signal);
    const active = read(f.page);
    controller.abort();
    f.resolve('one', 'two', 'three');
    await expect(cancelled).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' });
    await expect(active).resolves.toEqual(['one', 'two', 'three'].map(item));
    expect(await read(f.page)).toBe(await active);
    expect(f.open).toHaveBeenCalledTimes(1);
  });

  it('lets a replacement zoom join after the previous caller cancels', async () => {
    const f = fixture();
    const controller = new AbortController();
    const previous = read(f.page, controller.signal);
    controller.abort();
    await expect(previous).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' });
    const next = read(f.page);
    f.resolve('latest');
    await expect(next).resolves.toEqual([item('latest')]);
    expect(f.open).toHaveBeenCalledTimes(1);
  });

  it('does not start a worker read for an already abandoned page', async () => {
    const f = fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(read(f.page, controller.signal)).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' });
    expect(f.open).not.toHaveBeenCalled();
  });

  it('does not cache failures or reuse a different document revision by page number', async () => {
    const first = fixture();
    const second = fixture();
    const failed = read(first.page);
    first.reject(new Error('worker failed'));
    await expect(failed).rejects.toThrow('worker failed');

    const retry = read(first.page);
    first.resolve('first revision');
    await expect(retry).resolves.toEqual([item('first revision')]);

    const next = read(second.page);
    second.resolve('second revision');
    await expect(next).resolves.toEqual([item('second revision')]);
    first.page.destroyed = true;
    await expect(read(first.page)).rejects.toThrow('destroyed');
  });

  it('limits retained reads while keeping the most recent pages', async () => {
    const pages = Array.from({ length: 25 }, (_, index) => fixtureWithText('page ' + index));
    for (const f of pages) await read(f.page);
    await read(pages[24].page);
    await read(pages[0].page);
    expect(pages[24].open).toHaveBeenCalledOnce();
    expect(pages[0].open).toHaveBeenCalledTimes(2);
  });
});

function fixtureWithText(text: string) {
  const open = vi.fn(async () => chunk(text));
  return { page: { getTextContent: open } as unknown as PDFPageProxy, open };
}
