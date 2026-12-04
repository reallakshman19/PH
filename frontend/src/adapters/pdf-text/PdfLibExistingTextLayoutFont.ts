import { freeTextFace, isEmbeddedEditorFont } from '@/core/annotations/freeTextTypography';
import { embedEditorPdfFont } from '@/core/pdf-fonts/editorPdfFont';
import { standardFontForBaseFont } from './PdfLibExistingTextFont';
import type { pdfLib } from '@/core/pdf/lazyPdfLib';

type Lib = Awaited<ReturnType<typeof pdfLib>>;
type Doc = import('pdf-lib').PDFDocument;

/** Use the existing shipped fonts, not a second font system. Explicitly test
 * actual coverage; if none covers the text, retain an editable Writer draft. */
export async function embedExistingTextLayoutFont(document: Doc, lib: Lib, baseFont: string, text: string, family?: string) {
  const characters = Array.from(new Set(Array.from(text.replace(/[\r\n]/g, ''))));
  const covers = (font: import('pdf-lib').PDFFont) => {
    const supported = new Set(font.getCharacterSet());
    return characters.every(c => supported.has(c.codePointAt(0)!));
  };
  const face = freeTextFace(family ?? baseFont.replace(/-(?:BoldOblique|BoldItalic|Bold|Oblique|Italic)$/, ''));
  if (!isEmbeddedEditorFont(face)) {
    const standard = await document.embedFont(standardFontForBaseFont(baseFont, lib));
    if (covers(standard)) return standard;
  }
  const embedded = await findBundledTextFont(document, baseFont, characters, family);
  if (embedded) return embedded.font;
  throw new Error('No available PDF font covers the complete replacement text. Retain it as an editable Writer correction.');
}

/** Shared bundled-font lookup. Check its actual outline coverage, not labels. */
export async function findBundledTextFont(document: Doc, baseFont: string, characters: readonly string[], family?: string) {
  const face = freeTextFace(family ?? baseFont.replace(/-(?:BoldOblique|BoldItalic|Bold|Oblique|Italic)$/, ''));
  const bold = baseFont.includes('Bold'), italic = /Italic|Oblique/.test(baseFont);
  const preferred = face === 'mono' || face === 'plexMono' ? 'plexMono' : face === 'serif' || face === 'plexSerif' ? 'plexSerif' : 'plexSans';
  for (const candidate of new Set([preferred, 'plexSans', 'plexSerif', 'plexMono'] as const)) {
    try {
      const { font, outline } = await embedEditorPdfFont(document, candidate, bold, italic);
      if (outline && characters.every(c => outline.hasGlyphForCodePoint(c.codePointAt(0)!))) return { font, outline };
    } catch { /* try the next bundled face */ }
  }
  return undefined;
}

export function formatSourceTextFill(paint: import('@/core/existing-text/pageSpaceTextWalker').ExistingTextFillPaint | null | undefined, lib: Lib): string {
  if (!paint) return '0 g';
  return `${paint.components.map(value => lib.PDFNumber.of(value).toString()).join(' ')} ${paint.operator}`;
}
