import type { Font } from '@pdf-lib/fontkit';
import { FREE_TEXT_FONTS, isEmbeddedEditorFont, type FreeTextFace } from '../annotations/freeTextTypography';
import { loadArchivalFontkit } from '../pdfa/lazyFontkit';

type PDFDocument = import('pdf-lib').PDFDocument;
type PDFFont = import('pdf-lib').PDFFont;

// Unmodified IBM Plex v6.4.0 files at IBM/plex@383c681f015ed2626e919ec4e3cca16ccc204e9d.
// public/licenses/ibm-plex-ofl.txt ships with the app. Both this loader and
// editorFonts.css use the same static assets.
const fontAssets = import.meta.glob<string>('./assets/ibm-plex/*.ttf', {
  eager: true,
  query: '?url',
  import: 'default',
});

const standardVariants = {
  sans: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'],
  serif: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'],
  mono: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'],
} as const;
const plexVariants = ['Regular', 'Bold', 'Italic', 'BoldItalic'] as const;

// PDF text shows advance by each glyph's own width. Disabling these substitutions
// gives the annotation wrapper and the PDF writer the same character advances.
export const editorFontFeatures = { kern: false, liga: false, clig: false, calt: false };

export interface EditorPdfFont {
  font: PDFFont;
  outline?: Font;
}

const assetCache = new Map<string, Promise<{ bytes: Uint8Array; outline: Font }>>();
const documentFontCache = new WeakMap<PDFDocument, Map<string, Promise<EditorPdfFont>>>();

async function loadFontAsset(name: string) {
  const url = fontAssets['./assets/ibm-plex/' + name + '.ttf'];
  if (!url) throw new Error('The selected PDF font is unavailable.');
  const [response, fontkit] = await Promise.all([fetch(url), loadArchivalFontkit()]);
  if (!response.ok) throw new Error('The selected PDF font could not be loaded.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { bytes, outline: fontkit.create(bytes) };
}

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
    if (!isEmbeddedEditorFont(face)) return { font: await doc.embedFont(name) };
    let asset = assetCache.get(name);
    if (!asset) {
      asset = loadFontAsset(name).catch((error: unknown) => {
        assetCache.delete(name);
        throw error;
      });
      assetCache.set(name, asset);
    }
    const { bytes, outline } = await asset;
    doc.registerFontkit(await loadArchivalFontkit());
    const font = await doc.embedFont(bytes, { subset: true, features: editorFontFeatures });
    return { font, outline };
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
