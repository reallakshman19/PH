import { parseWriterTabStops, serializeWriterTabStops, WRITER_TAB_STOPS_PROPERTY } from './writerTabStops';
// Writer uses one logical canvas pixel per document point at 100% zoom.
export const WRITER_TYPOGRAPHY_STATE_KEY = 'writerTypography';
export function readSerializedBlockTypography(node: { style?: string; $?: unknown }): string | undefined {
  const state = node.$;
  if (state && typeof state === 'object' && WRITER_TYPOGRAPHY_STATE_KEY in state) {
    const saved = (state as Record<string, unknown>)[WRITER_TYPOGRAPHY_STATE_KEY];
    if (typeof saved === 'string') return saved;
  }
  return node.style;
}
export const WRITER_BLOCK_TYPOGRAPHY = ['margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'text-indent', 'line-height', 'tab-size', WRITER_TAB_STOPS_PROPERTY] as const;
export const WRITER_INLINE_TYPOGRAPHY = ['font-family', 'font-size', 'color', 'background-color', 'font-variant-caps', 'font-weight', 'font-style', 'text-decoration', 'letter-spacing'] as const;

export function readWriterCss(style: string | undefined): Map<string, string> {
  const declarations = new Map<string, string>();
  for (const declaration of (style ?? '').split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 1) continue;
    declarations.set(declaration.slice(0, colon).trim().toLowerCase(), declaration.slice(colon + 1).trim());
  }
  return declarations;
}

export function readWriterLogicalLength(value: string | undefined, min = 0, max = 144): number | undefined {
  const match = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|pt|in|cm|mm)?$/i.exec(value ?? '');
  if (!match) return undefined;
  const n = Number(match[1]);
  if (!match[2] && n !== 0) return undefined;
  const points = n * ({ px: 1, pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4 }[match[2]?.toLowerCase()] ?? 1);
  return points >= min && points <= max ? points : undefined;
}

export function readWriterTabStopDeclaration(value: string | undefined) {
  return parseWriterTabStops(value, token => readWriterLogicalLength(token, -1584, 1584));
}

export function readWriterParagraphTypography(style: string | undefined) {
  const css = readWriterCss(style);
  const line = css.get('line-height') ?? '';
  const ratio = /^(?:\d*(?:\.\d+)|\d+)%?$/.test(line) ? parseFloat(line) / (line.endsWith('%') ? 100 : 1) : undefined;
  return {
    before: readWriterLogicalLength(css.get('margin-top')),
    after: readWriterLogicalLength(css.get('margin-bottom')),
    left: readWriterLogicalLength(css.get('margin-left')),
    right: readWriterLogicalLength(css.get('margin-right')),
    firstLine: readWriterLogicalLength(css.get('text-indent'), -144),
    line: ratio !== undefined && ratio >= 0.8 && ratio <= 3 ? ratio : undefined,
    linePoints: readWriterLogicalLength(line, 6, 144),
    tabInterval: readWriterLogicalLength(css.get('tab-size'), 4, 144),
    tabStops: readWriterTabStopDeclaration(css.get(WRITER_TAB_STOPS_PROPERTY)),
  };
}

export function normalizedBlockTypography(style: string | undefined): Map<string, string> {
  const { before, after, left, right, firstLine, line, linePoints, tabInterval, tabStops } = readWriterParagraphTypography(style);
  const result = new Map<string, string>();
  const lengths = [before, right, after, left, firstLine, linePoints, tabInterval];
  WRITER_BLOCK_TYPOGRAPHY.forEach((property, index) => {
    const length = lengths[index];
    if (property === WRITER_TAB_STOPS_PROPERTY && tabStops) result.set(property, serializeWriterTabStops(tabStops));
    else if (property === 'line-height' && line !== undefined) result.set(property, String(line));
    else if (length !== undefined) result.set(property, `${length}px`);
  });
  return result;
}
