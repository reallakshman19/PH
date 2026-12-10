import type { Font } from '@pdf-lib/fontkit';
import { FREE_TEXT_FONTS, isEmbeddedEditorFont, type FreeTextFace } from '../annotations/freeTextTypography';
import { BUNDLED_PDF_FAMILIES, bundledFontStyle, embedBundledPdfFace, editorFontFeatures } from './bundledFontCatalog';
export { editorFontFeatures } from './bundledFontCatalog';

type PDFDocument = import('pdf-lib').PDFDocument;
type PDFFont = import('pdf-lib').PDFFont;

const standardVariants = {
  sans: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'],
  serif: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'],
  mono: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'],
} as const;
const plexVariants = ['Regular', 'Bold', 'Italic', 'BoldItalic'] as const;

export interface EditorPdfFont {
  font: PDFFont;
  outline?: Font;
}

const documentFontCache = new WeakMap<PDFDocument, Map<string, Promise<EditorPdfFont>>>();

export function editorPdfFontName(face: FreeTextFace, bold = false, italic = false): string {
  const index = (bold ? 1 : 0) + (italic ? 2 : 0);
  return isEmbeddedEditorFont(face)
    ? FREE_TEXT_FONTS[face].pdf + '-' + plexVariants[index]
    : standardVariants[face][index];
}

export function embedEditorPdfFont(
  doc: PDFDocument,
  face: FreeTextFace,
  bold = false,
  italic = false,
): Promise<EditorPdfFont> {
  // Bundled resources have their own publication-aware cache. Do not
  // retain a second promise that can outlive a serialized subset.
  if (isEmbeddedEditorFont(face)) {
    const family=BUNDLED_PDF_FAMILIES.find(entry=>entry.id===FREE_TEXT_FONTS[face].pdf);
    if(!family)return Promise.reject(Error('The selected PDF font is unavailable.'));
    return embedBundledPdfFace(doc,family,bundledFontStyle(bold,italic));
  }
  const name = editorPdfFontName(face, bold, italic);
  let cache = documentFontCache.get(doc);
  if (!cache) {
    cache = new Map();
    documentFontCache.set(doc, cache);
  }
  const cached = cache.get(name);
  if (cached) return cached;

  const fonts = cache;
  const loaded = (async () => {
    return { font: await doc.embedFont(name) };
  })().catch((error: unknown) => {
    fonts.delete(name);
    throw error;
  });
  fonts.set(name, loaded);
  return loaded;
}

/** Bounds of the glyphs a PDF text show paints, relative to its baseline. */
export function measureEditorFontInk(
  outline: Font,
  text: string,
  fontSize: number,
  charSpacing: number,
  horizontalScale: number,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (![fontSize, charSpacing, horizontalScale].every(Number.isFinite) || fontSize <= 0 || horizontalScale <= 0) {
    throw new Error('The selected PDF font has invalid replacement dimensions.');
  }
  if (Array.from(text).some((character) => !outline.hasGlyphForCodePoint(character.codePointAt(0)!))) {
    throw new Error('The selected PDF font does not contain all replacement characters.');
  }
  const unit = fontSize / outline.unitsPerEm;
  let cursor = 0;
  let result: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  for (const glyph of outline.layout(text, editorFontFeatures).glyphs) {
    const { minX, minY, maxX, maxY } = glyph.bbox;
    if (minX <= maxX && minY <= maxY) {
      const glyphInk = {
        minX: (cursor + minX * unit) * horizontalScale,
        maxX: (cursor + maxX * unit) * horizontalScale,
        minY: minY * unit,
        maxY: maxY * unit,
      };
      result = result ? {
        minX: Math.min(result.minX, glyphInk.minX),
        minY: Math.min(result.minY, glyphInk.minY),
        maxX: Math.max(result.maxX, glyphInk.maxX),
        maxY: Math.max(result.maxY, glyphInk.maxY),
      } : glyphInk;
    }
    cursor += glyph.advanceWidth * unit + charSpacing;
  }
  return result;
}
