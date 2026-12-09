import { freeTextFace, isEmbeddedEditorFont } from '@/core/annotations/freeTextTypography';
import { bundledFontStyle, findBundledRecoveryFace } from '@/core/pdf-fonts/bundledFontCatalog';
import { lookupBundledFamily } from '@/core/pdf-fonts/fontCatalogMetadata';
import { getPreferredBundledFont, fontHasUsableCharacter } from '@/core/pdf-fonts/localFontLibrary';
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
export async function findBundledTextFont(document: Doc, baseFont: string, characters: readonly string[], family?: string, sourceFamily?: string) {
  const face = freeTextFace(family ?? baseFont.replace(/-(?:BoldOblique|BoldItalic|Bold|Oblique|Italic)$/, ''));
  const bold=baseFont.includes('Bold'), italic=/Italic|Oblique/.test(baseFont);
  const category=lookupBundledFamily(family??sourceFamily??baseFont)?.category ?? (face==='mono'||face==='plexMono'?'mono':face==='serif'||face==='plexSerif'?'serif':'sans');
  const explicit=family&&isEmbeddedEditorFont(face);
  if(explicit){
    try{
      const existing=await embedEditorPdfFont(document,face,bold,italic);
      if(existing.outline&&characters.every(c=>fontHasUsableCharacter(existing.outline!,c)))
        return {...existing,outline:existing.outline, family:lookupBundledFamily(family),style:bundledFontStyle(bold,italic)};
    }catch{/* use the shared resolver */}
  }
  return findBundledRecoveryFace(document,sourceFamily??family??baseFont,category,
    bundledFontStyle(bold,italic),characters,await getPreferredBundledFont());
}

export function formatSourceTextFill(paint: import('@/core/existing-text/pageSpaceTextWalker').ExistingTextFillPaint | null | undefined, lib: Lib): string {
  if (!paint) return '0 g';
  return `${paint.components.map(value => lib.PDFNumber.of(value).toString()).join(' ')} ${paint.operator}`;
}
