import { throwIfAborted } from '../cancellation/operationCancellation';
import { readNativePageResource } from './nativePageRead';
import { getCachedNativeEvidence, rememberNativeEvidence } from './nativeEvidenceCache';

/** PDF.js text normalization changes source strings and may change item identity.
 * Preserve both modes explicitly; a native editor cannot use a raw result as a
 * substitute for its normalized source index, or vice versa. */
export type NativeTextPolicy = 'normalized' | 'raw';
type TextContent = { items: readonly unknown[]; styles?: object };
type PageIdentity = object;
const destroyed = (page: PageIdentity) => 'destroyed' in page && page.destroyed === true;
function textLength(item: unknown): number {
  return typeof item === 'object' && item !== null && 'str' in item && typeof item.str === 'string'
    ? item.str.length : 0;
}

function remember(page: object, variant:string, content: TextContent): void {
  const styles = Object.entries(content.styles ?? {});
  const items = content.items.length + styles.length;
  const chars = content.items.reduce<number>((sum, item) => sum + textLength(item), 0)
    + styles.reduce((sum, [key, style]) => sum + key.length +
      (typeof style === 'object' && style !== null && 'fontFamily' in style && typeof style.fontFamily === 'string'
        ? style.fontFamily.length : 0), 0);
  rememberNativeEvidence(page,variant,content,{items,chars,estimatedBytes:items*128+chars*2});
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
  const variant='text:'+policy;
  const cached=getCachedNativeEvidence<T>(page,variant);
  if(cached)return cached;
  return readNativePageResource(page, variant, async () => {
    const content = await read();
    if (!destroyed(page)) remember(page, variant, content);
    return content;
  }, signal);
}
