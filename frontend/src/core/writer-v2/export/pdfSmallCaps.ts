import type { pdfLib } from '@/core/pdf/lazyPdfLib';
type Color = import('pdf-lib').Color;
type PDFDocument = import('pdf-lib').PDFDocument;
type PDFFont = import('pdf-lib').PDFFont;
type PDFName = import('pdf-lib').PDFName;
type PDFPage = import('pdf-lib').PDFPage;

// Optical approximation when the original Word font is not embedded. Glyphs
// come from the same font variant as the surrounding text.
export const PDF_SMALL_CAPS_SCALE = 0.8;

interface RunPart {
  source: string;
  visible: string;
  scale: number;
}

const repertoire = new WeakMap<PDFFont, Set<number>>();

export function smallCapsParts(font: PDFFont, text: string): RunPart[] {
  let supported = repertoire.get(font);
  if (!supported) {
    supported = new Set(font.getCharacterSet());
    repertoire.set(font, supported);
  }
  const result: RunPart[] = [];
  for (const source of text) {
    const upper = source.toUpperCase();
    // Don't expand a character (e.g. ß) or fold distinct characters into
    // the same PDF glyph code. Keep the original if no reversible cap exists.
    const cap = source.length === 1 && upper.length === 1 && source !== upper
      && upper.toLowerCase() === source && supported.has(upper.charCodeAt(0))
      && supported.has(source.charCodeAt(0));
    const scale = cap ? PDF_SMALL_CAPS_SCALE : 1;
    const visible = cap ? upper : source;
    const previous = result.at(-1);
    if (previous?.scale === scale) {
      previous.source += source;
      previous.visible += visible;
    } else result.push({ source, visible, scale });
  }
  return result;
}

/**
 * Lowercase source characters are painted with smaller uppercase glyphs
 * through an export-local font alias. Its own ToUnicode table maps those
 * glyph codes to the original text, without touching the normal font's map
 * or adding an invisible second layer that could duplicate selection.
 */
export class PdfSmallCapsFonts {
  private readonly cmap = new Map<PDFFont, Map<string, string>>();
  private readonly pageFonts = new WeakMap<PDFPage, Map<PDFFont, PDFName>>();

  private readonly pdf: Awaited<ReturnType<typeof pdfLib>>;

  constructor(pdf: Awaited<ReturnType<typeof pdfLib>>) {
    this.pdf = pdf;
  }

  drawPart(
    page: PDFPage,
    font: PDFFont,
    part: RunPart,
    x: number,
    y: number,
    size: number,
    color: Color,
    spacing = 0,
  ): void {
    const chars = [...part.visible];
    const codes = chars.map(char => font.encodeText(char).asString().toUpperCase());
    let mapping = this.cmap.get(font);
    if (!mapping) {
      mapping = new Map();
      this.cmap.set(font, mapping);
    }
    const source = [...part.source];
    codes.forEach((code, index) => {
      if (!/^(?:[\dA-F]{2}|[\dA-F]{4})$/.test(code)) throw new Error('Writer small caps require one glyph per letter.');
      const lower = source[index].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
      const found = mapping.get(code);
      if (found && found !== lower) throw new Error('Writer small caps encountered a conflicting font mapping.');
      mapping.set(code, lower);
    });

    this.drawTracked(page, font, codes.join(''), x, y, size, color, spacing);
  }

  drawTrackedText(page: PDFPage, font: PDFFont, text: string, x: number, y: number, size: number, color: Color, spacing: number): void {
    const encoded = [...text].map(char => font.encodeText(char).asString()).join('');
    this.drawTracked(page, font, encoded, x, y, size, color, spacing);
  }

  private drawTracked(page: PDFPage, font: PDFFont, codes: string, x: number, y: number, size: number, color: Color, spacing: number) {
    let resources = this.pageFonts.get(page);
    if (!resources) {
      resources = new Map();
      this.pageFonts.set(page, resources);
    }
    let key = resources.get(font);
    if (!key) {
      key = page.node.newFontDictionary(font.name, font.ref);
      resources.set(font, key);
    }
    // Emit the per-character glyph codes directly so shaping/ligature
    // substitution cannot change the codes after mapping them to Unicode.
    const { degrees, drawLinesOfText, PDFHexString, setCharacterSpacing } = this.pdf;
    const operators = drawLinesOfText([PDFHexString.of(codes)], {
      color, font: key, size, x, y, lineHeight: size,
      rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0),
    });
    // drawLinesOfText encapsulates a text object in saved graphics state.
    const begin = operators.findIndex(operator => operator.toString() === 'BT');
    if (spacing && begin !== -1) operators.splice(begin + 1, 0, setCharacterSpacing(spacing));
    page.pushOperators(...operators);
  }

  async finalize(doc: PDFDocument): Promise<void> {
    if (!this.cmap.size) return;
    const { PDFDict, PDFName } = this.pdf;
    for (const [font, entries] of this.cmap) {
      // Flush the alias font itself before setting its map. A later document
      // save won't overwrite an embedded font unless new glyphs are drawn.
      await font.embed();
      const dict = doc.context.lookup(font.ref, PDFDict);
      const width = entries.keys().next().value?.length;
      if (!width || [...entries.keys()].some(code => code.length !== width)) throw new Error('Invalid Writer small-caps glyph codes.');
      const mappings = [...entries].sort(([a], [b]) => a.localeCompare(b));
      const blocks = [];
      for (let i = 0; i < mappings.length; i += 100) {
        const batch = mappings.slice(i, i + 100);
        blocks.push(`${batch.length} beginbfchar\n${batch.map(([code, value]) => `<${code}> <${value}>`).join('\n')}\nendbfchar`);
      }
      const cmap = [
        '/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap',
        '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
        '/CMapName /WriterSmallCapsUnicode def', '/CMapType 2 def',
        '1 begincodespacerange', `<${'0'.repeat(width)}> <${'F'.repeat(width)}>`, 'endcodespacerange',
        ...blocks, 'endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end', '',
      ].join('\n');
      dict.set(PDFName.of('ToUnicode'), doc.context.register(doc.context.flateStream(cmap)));
    }
  }
}
