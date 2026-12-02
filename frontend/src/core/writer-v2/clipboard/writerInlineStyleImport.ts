import { $createTabNode, $isElementNode, $isTextNode, ParagraphNode, TextNode, type DOMConversionMap } from 'lexical';
import { HeadingNode } from '@lexical/rich-text';
import { $setWriterBlockTypography } from '../editor/writerBlockTypographyState';
import { normalizedBlockTypography, WRITER_INLINE_TYPOGRAPHY } from '../editor/writerParagraphTypography';

const css = (values: Map<string, string>) => [...values].map(([k, v]) => `${k}: ${v}`).join('; ');
const tags = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'];

/** Apply admitted style data without replacing Lexical's semantic mark/link converters. */
export const writerInlineStyleImport: DOMConversionMap = {
  span: (element) => element.hasAttribute('data-writer-tab')
    ? { priority: 4, conversion: () => ({ node: $createTabNode() }) }
    : null,
  ...Object.fromEntries(tags.map(tag => [tag, (element: HTMLElement) => {
    const block = normalizedBlockTypography(element.getAttribute('style') ?? undefined);
    if (!block.size) return null;
    const fallback = tag === 'p' ? ParagraphNode.importDOM()?.p?.(element) : HeadingNode.importDOM()?.[tag]?.(element);
    if (!fallback) return null;
    return {
      priority: 2,
      conversion: (node: HTMLElement) => {
        const output = fallback.conversion(node);
        if (output && !Array.isArray(output.node) && $isElementNode(output.node)) $setWriterBlockTypography(output.node, css(block));
        return output;
      },
    };
  }])),
  '#text': (node) => {
    const fallback = TextNode.importDOM()?.['#text']?.(node);
    if (!fallback) return null;
    const inline = new Map<string, string>();
    for (let element = node.parentElement; element && !['BODY', 'HTML'].includes(element.tagName); element = element.parentElement) {
      if (!element.style) continue;
      for (const property of WRITER_INLINE_TYPOGRAPHY) {
        const value = element.style.getPropertyValue(property).trim();
        if (value && !inline.has(property)) inline.set(property, value);
      }
    }
    if (!inline.size) return null;
    return {
      priority: 2,
      conversion: (dom) => {
        const output = fallback.conversion(dom);
        if (output && !Array.isArray(output.node) && $isTextNode(output.node)) output.node.setStyle(css(inline));
        return output;
      },
    };
  },
};
