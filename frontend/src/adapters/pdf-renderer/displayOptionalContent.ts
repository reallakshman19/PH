import type { PDFDocumentProxy } from 'pdfjs-dist';
import { warn } from '@/core/logger/service';

type Config = Awaited<ReturnType<PDFDocumentProxy['getOptionalContentConfig']>>;
const reported = new WeakMap<PDFDocumentProxy, Set<string>>();

/** Keep PDF.js's visible fallback for an undeclared direct /OCG reference.
 * Report it once per document in the app log. Do not change the source PDF,
 * valid layer state or nested /OCMD memberships/visibility expressions.
 */
export async function displayOptionalContent(doc: PDFDocumentProxy): Promise<Config> {
  const config = await doc.getOptionalContentConfig({ intent: 'display' });
  if (typeof config?.getGroup !== 'function' || typeof config.getOrder !== 'function' ||
    typeof config.isVisible !== 'function' || config.getOrder() === null) return config;

  const seen = reported.get(doc) ?? new Set<string>();
  reported.set(doc, seen);
  const isVisible = (group: { type?: unknown; id?: unknown } | null) => {
    if (group?.type === 'OCG' && typeof group.id === 'string' && !config.getGroup(group.id)) {
      if (!seen.has(group.id)) {
        seen.add(group.id);
        warn('pdf-renderer', 'An undeclared PDF layer is displayed using the PDF.js fallback.', { layer: group.id });
      }
      return true;
    }
    return config.isVisible(group);
  };

  return new Proxy(config, {
    get(target, key) {
      if (key === 'isVisible') return isVisible;
      // PDF.js uses private fields; preserve the original method receiver.
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
