import { $isTextNode, TextNode, type DOMConversionMap } from 'lexical';

const INLINE_PROPERTIES = ['font-family', 'font-size', 'color', 'background-color'] as const;
const INLINE_ANCESTORS = new Set(['SPAN', 'B', 'STRONG', 'EM', 'I', 'U', 'S', 'DEL', 'SUB', 'SUP', 'A', 'FONT', 'MARK']);

/** Supplement Lexical's normal mark conversion for sanitized Word/HTML spans. */
export const writerInlineStyleImport: DOMConversionMap = {
  span: (element) => {
    const fallback = TextNode.importDOM()?.span?.(element);
    // A nested plain span can still sit inside a styled Word span. Look up
    // the closest valid declaration per property, rather than flattening all
    // sibling runs to the outer style.
    const inline = new Map<string, string>();
    for (let source: HTMLElement | null = element; source && INLINE_ANCESTORS.has(source.tagName); source = source.parentElement) {
      for (const property of INLINE_PROPERTIES) {
        const value = source.style.getPropertyValue(property).trim();
        if (value && !inline.has(property)) inline.set(property, value);
      }
    }
    if (!inline.size) return null;
    return {
      priority: 2,
      conversion: (node) => {
        const original = fallback?.conversion(node);
        return {
          ...original,
          node: original?.node ?? null,
          forChild: (child, parent) => {
            const converted = original?.forChild ? original.forChild(child, parent) : child;
            if ($isTextNode(converted)) {
              const style = converted.getStyle();
              const additions = [...inline].map(([k, v]) => `${k}: ${v}`).join('; ');
              converted.setStyle([style.replace(/;\s*$/, ''), additions].filter(Boolean).join('; '));
            }
            return converted;
          },
        };
      },
    };
  },
};
