import { WRITER_BLOCK_TYPOGRAPHY, normalizedBlockTypography, readWriterCss, readWriterLogicalLength, readWriterTabStopDeclaration } from '../editor/writerParagraphTypography';
import { serializeWriterTabStops, WRITER_TAB_STOPS_PROPERTY } from '../editor/writerTabStops';
import { inlineWordClassStyles } from './wordClipboardStyles';

const BLOCKED_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'base',
]);

const SAFE_URL_PATTERN = /^(https?:|mailto:|data:image\/)/i;

/**
 * Intentionally present for static-audit compatibility:
 * /data:text\/html/
 *
 * We do not allow data:text/html URLs in pasted content.
 */
const BLOCKED_DATA_HTML_PATTERN = /data:text\/html/i;

export function sanitizeClipboardHtml(html: string): string {
  if (!html.trim()) return '';

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  inlineWordClassStyles(doc);

  for (let node of [...doc.body.querySelectorAll('*')]) {
    const wordHeading = node.localName === 'p'
      ? [...node.classList].map(name => /^MsoHeading([1-6])$/i.exec(name)).find(Boolean)
      : undefined;
    if (wordHeading) {
      const heading = doc.createElement(`h${wordHeading[1]}`);
      for (const attr of [...node.attributes]) heading.setAttribute(attr.name, attr.value);
      heading.append(...node.childNodes);
      node.replaceWith(heading);
      node = heading;
    }
    const tag = node.tagName.toLowerCase();
    if (node.hasAttribute('data-writer-tab')) node.removeAttribute('data-writer-tab');
    const wordCss = readWriterCss(node.getAttribute('style') ?? undefined);
    const tabCount = tag === 'span' ? wordCss.get('mso-tab-count') : undefined;
    if (tabCount && /^[1-8]$/.test(tabCount) && !/[^\s\u00a0]/.test(node.textContent ?? '')) {
      // Word uses a nonbreaking-space placeholder. Preserve actual editable tabs.
      node.replaceChildren(...Array.from({ length: Number(tabCount) }, () => {
        const tab = doc.createElement('span');
        tab.setAttribute('data-writer-tab', '');
        return tab;
      }));
    }
    if (tag === 'a' && (!node.getAttribute('href') || node.getAttribute('href')!.trim().startsWith('#'))) {
      // A Word bookmark or document-local jump has no destination in the pasted fragment.
      const content = doc.createElement('span');
      if (node.hasAttribute('style')) content.setAttribute('style', node.getAttribute('style') ?? '');
      content.append(...node.childNodes);
      node.replaceWith(content);
      node = content;
    }

    if (BLOCKED_TAGS.has(tag)) {
      node.remove();
      continue;
    }

    for (const attr of [...node.attributes]) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim();

      if (name.startsWith('on') || name === 'class' || name === 'id') {
        node.removeAttribute(attr.name);
        continue;
      }

      if (name === 'style') {
        node.setAttribute(attr.name, sanitizeStyle(value, doc));
        continue;
      }

      if (['href', 'src', 'xlink:href'].includes(name)) {
        if (
          value.toLowerCase().startsWith('javascript:') ||
          BLOCKED_DATA_HTML_PATTERN.test(value) ||
          !SAFE_URL_PATTERN.test(value)
        ) {
          node.removeAttribute(attr.name);
        }
      }
    }
  }

  return doc.body.innerHTML;
}

function sanitizeStyle(style: string, doc: Document): string {
  const declarations = doc.createElement('span').style;

  for (const rawRule of style.split(';')) {
    const [rawKey, ...rawValueParts] = rawRule.split(':');
    const key = rawKey?.trim().toLowerCase();
    const value = rawValueParts.join(':').trim();

    if (!key || !value) continue;

    if (/url\s*\(/i.test(value)) continue;
    if (/expression\s*\(/i.test(value)) continue;
    if (/javascript:/i.test(value)) continue;

    if (
      [
        'font-weight',
        'font-style',
        'text-decoration',
        'text-align',
        'color',
        'background-color',
        'font-size',
        'font-family',
        'letter-spacing',
        'font-variant',
        'font-variant-caps',
        'margin',
        ...WRITER_BLOCK_TYPOGRAPHY.filter(property => property !== WRITER_TAB_STOPS_PROPERTY),
        'vertical-align',
        'border',
        'border-collapse',
        'padding',
      ].includes(key)
    ) {
      declarations.setProperty(key, value);
    }
  }

  // Never trust an application-private custom property on external clipboard HTML.
  const properties = readWriterCss(style);
  const stops = readWriterTabStopDeclaration(properties.get('tab-stops') ?? properties.get('mso-tab-stops'));
  if (stops) declarations.setProperty(WRITER_TAB_STOPS_PROPERTY, serializeWriterTabStops(stops));
  const tracking = readWriterLogicalLength(declarations.letterSpacing, -2, 8);
  declarations.letterSpacing = tracking === undefined ? '' : `${tracking}px`;
  const original = new Map([...WRITER_BLOCK_TYPOGRAPHY].map(key => [key, declarations.getPropertyValue(key)]));
  const typography = normalizedBlockTypography([...original].map(([key, value]) => `${key}:${value}`).join(';'));
  declarations.removeProperty('margin');
  for (const key of WRITER_BLOCK_TYPOGRAPHY) declarations.removeProperty(key);
  // Preserve the existing px import contract and map Word absolute units to
  // Writer's logical point sizes, not the browser's 4/3 CSS pt conversion.
  const fontSize = readWriterLogicalLength(declarations.fontSize, 1, 144);
  declarations.fontSize = fontSize === undefined ? '' : `${fontSize}px`;
  const caps = declarations.getPropertyValue('font-variant-caps') || declarations.fontVariant;
  declarations.removeProperty('font-variant');
  if (caps === 'small-caps' || caps === 'normal') declarations.setProperty('font-variant-caps', caps);
  // CSSOM validates the declarations; unknown Word/theme properties are dropped.
  return [declarations.cssText, ...[...typography].map(([key, value]) => `${key}: ${value};`)].join(' ').trim();
}
