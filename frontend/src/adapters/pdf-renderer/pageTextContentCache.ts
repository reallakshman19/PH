import type { PDFPageProxy } from 'pdfjs-dist';
import { raceWithAbort, throwIfAborted } from '@/core/cancellation/operationCancellation';
type TextContent = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;

type Items = TextContent['items'];
// Only cache the raw items, whose identity/order is independent of viewport.
const MAX_PAGES = 24;
const MAX_ITEMS = 24_000;
const MAX_CHARS = 1_000_000;
type Entry = { items: Items; chars: number };
const tokens = new WeakMap<PDFPageProxy, object>();
const recent = new Map<object, Entry>();
const inFlight = new WeakMap<PDFPageProxy, Promise<Items>>();
let itemCount = 0;
let charCount = 0;

function remember(token: object, items: Items) {
  if (items.length > MAX_ITEMS) return;
  const chars = items.reduce((sum, item) => sum + ('str' in item ? item.str.length : 0), 0);
  if (chars > MAX_CHARS) return;
  while (recent.size >= MAX_PAGES || itemCount + items.length > MAX_ITEMS || charCount + chars > MAX_CHARS) {
    const oldest = recent.entries().next().value;
    if (!oldest) break;
    recent.delete(oldest[0]);
    itemCount -= oldest[1].items.length;
    charCount -= oldest[1].chars;
  }
  recent.set(token, { items, chars });
  itemCount += items.length;
  charCount += chars;
}

function startRead(page: PDFPageProxy, token: object): Promise<Items> {
  // PDF.js owns this worker stream. Cancelling its reader while the document
  // transport is destroyed can surface spurious closed-stream browser errors.
  // Abort only the consumer; let the shared extraction finish or fail.
  const pending = page.getTextContent().then(({ items }) => {
    if (!page.destroyed) remember(token, items);
    return items;
  }).finally(() => inFlight.delete(page));
  inFlight.set(page, pending);
  return pending;
}

export async function readPageTextItems(
  page: PDFPageProxy, signal: AbortSignal | undefined, operation: string,
): Promise<readonly Items[number][]> {
  throwIfAborted(signal, operation);
  if (page.destroyed) throw new Error('PDF page was destroyed.');
  let token = tokens.get(page);
  if (!token) {
    token = {};
    tokens.set(page, token);
  }
  const cached = recent.get(token);
  if (cached) {
    recent.delete(token);
    recent.set(token, cached);
    return cached.items;
  }

  return raceWithAbort(inFlight.get(page) ?? startRead(page, token), signal, operation);
}
