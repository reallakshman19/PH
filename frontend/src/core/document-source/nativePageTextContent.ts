import { throwIfAborted } from '../cancellation/operationCancellation';
import { readNativePageResource } from './nativePageRead';

/** PDF.js text normalization changes source strings and may change item identity.
 * Preserve both modes explicitly; a native editor cannot use a raw result as a
 * substitute for its normalized source index, or vice versa. */
export type NativeTextPolicy = 'normalized' | 'raw';
type TextContent = { items: readonly unknown[]; styles?: object };
type PageIdentity = object;
const destroyed = (page: PageIdentity) => 'destroyed' in page && page.destroyed === true;
type Entry = { content: TextContent; items: number; chars: number };

// Preserve the existing renderer cache's aggregate retention budget. Entries
// now include both policies and font styles, not just normalized item arrays.
// D03 will move these existing limits to shared configurable resource settings.
const MAX_PAGES = 24;
const MAX_ITEMS = 24_000;
const MAX_CHARS = 1_000_000;
const tokens = new WeakMap<object, Map<NativeTextPolicy, object>>();
const recent = new Map<object, Entry>();
let itemCount = 0;
let charCount = 0;

function tokenFor(page: object, policy: NativeTextPolicy): object {
  let variants = tokens.get(page);
  if (!variants) { variants = new Map(); tokens.set(page, variants); }
  let token = variants.get(policy);
  if (!token) { token = {}; variants.set(policy, token); }
  return token;
}

function textLength(item: unknown): number {
  return typeof item === 'object' && item !== null && 'str' in item && typeof item.str === 'string'
    ? item.str.length : 0;
}

function remember(token: object, content: TextContent): void {
  const styles = Object.entries(content.styles ?? {});
  const items = content.items.length + styles.length;
  const chars = content.items.reduce<number>((sum, item) => sum + textLength(item), 0)
    + styles.reduce((sum, [key, style]) => sum + key.length +
      (typeof style === 'object' && style !== null && 'fontFamily' in style && typeof style.fontFamily === 'string'
        ? style.fontFamily.length : 0), 0);
  if (items > MAX_ITEMS || chars > MAX_CHARS) return;
  while (recent.size >= MAX_PAGES || itemCount + items > MAX_ITEMS || charCount + chars > MAX_CHARS) {
    const oldest = recent.entries().next().value;
    if (!oldest) break;
    recent.delete(oldest[0]);
    itemCount -= oldest[1].items;
    charCount -= oldest[1].chars;
  }
  recent.set(token, { content, items, chars });
  itemCount += items;
  charCount += chars;
}

/** One bounded native text owner for renderer, search, editor, OCR and CAD.
 * PDF.js proxy identity is scoped to its immutable document lease, not page
 * number. Read-only consumers must not mutate the shared PDF.js result.
 * Cancellation is local to a consumer; failed/destroyed reads are not retained.
 * No cross-revision reuse is implied by this runtime cache.
 */
export async function readNativePageTextContent<T extends TextContent>(
  page: PageIdentity, policy: NativeTextPolicy, read: () => Promise<T>,
  signal: AbortSignal | undefined, operation: string,
): Promise<T> {
  throwIfAborted(signal, operation);
  if (destroyed(page)) throw new Error('PDF page was destroyed.');
  const token = tokenFor(page, policy);
  const cached = recent.get(token);
  if (cached) {
    recent.delete(token);
    recent.set(token, cached);
    return cached.content as T;
  }
  return readNativePageResource(page, 'text:' + policy, async () => {
    const content = await read();
    if (!destroyed(page)) remember(token, content);
    return content;
  }, signal);
}
