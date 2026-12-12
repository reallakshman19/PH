import { BUNDLED_PDF_FAMILIES, lookupBundledFamily } from '../pdf-fonts/fontCatalogMetadata';
// Each choice has a matching PDF face. The Plex browser families are separate
// from the application's UI font so the preview uses the exact embeddable face.
export const FREE_TEXT_FONTS = {
  sans: { label: 'Helvetica', css: 'Helvetica, Arial, sans-serif', pdf: 'Helvetica' },
  serif: { label: 'Times New Roman', css: 'Times New Roman, Times, serif', pdf: 'Times-Roman' },
  mono: { label: 'Courier New', css: 'Courier New, Courier, monospace', pdf: 'Courier' },
  plexSans: { label: 'IBM Plex Sans', css: '"PDF Hub IBM Plex Sans", sans-serif', pdf: 'IBMPlexSans' },
  plexSerif: { label: 'IBM Plex Serif', css: '"PDF Hub IBM Plex Serif", serif', pdf: 'IBMPlexSerif' },
  plexMono: { label: 'IBM Plex Mono', css: '"PDF Hub IBM Plex Mono", monospace', pdf: 'IBMPlexMono' },
  liberationSans: { label: 'Liberation Sans', css: '"Liberation Sans", sans-serif', pdf: 'LiberationSans' },
  carlito: { label: 'Carlito', css: 'Carlito, sans-serif', pdf: 'Carlito' },
  caladea: { label: 'Caladea', css: 'Caladea, serif', pdf: 'Caladea' },
  tinos: { label: 'Tinos', css: 'Tinos, serif', pdf: 'Tinos' },
  cousine: { label: 'Cousine', css: 'Cousine, monospace', pdf: 'Cousine' },
  notoSans: { label: 'Noto Sans', css: '"Noto Sans", sans-serif', pdf: 'NotoSans' },
  notoSerif: { label: 'Noto Serif', css: '"Noto Serif", serif', pdf: 'NotoSerif' },
} as const;

export type FreeTextFace = keyof typeof FREE_TEXT_FONTS;
export type EditablePdfFontFamily = (typeof FREE_TEXT_FONTS)[FreeTextFace]['pdf'];
export const STANDARD_NATIVE_REPLACEMENT_FONTS = ['Helvetica', 'Times-Roman', 'Courier'] as const;
export const NATIVE_REPLACEMENT_FONTS: readonly EditablePdfFontFamily[] = Object.values(FREE_TEXT_FONTS).map(font => font.pdf);
export const MIN_FREE_TEXT_FONT_SIZE = 6;
export const MAX_FREE_TEXT_FONT_SIZE = 144;

export function isEditablePdfFontFamily(value: unknown): value is EditablePdfFontFamily {
  return Object.values(FREE_TEXT_FONTS).some((font) => font.pdf === value);
}

export function isEmbeddedEditorFont(face: FreeTextFace): face is Exclude<FreeTextFace, 'sans' | 'serif' | 'mono'> {
  return face !== 'sans' && face !== 'serif' && face !== 'mono';
}

export function freeTextFace(family?: string): FreeTextFace {
  const primary = (family ?? '').split(',')[0].replace(/["']/g, '').trim().toLowerCase();
  const bundled = lookupBundledFamily(primary);
  if (bundled && BUNDLED_PDF_FAMILIES.includes(bundled)) {
    const match = (Object.keys(FREE_TEXT_FONTS) as FreeTextFace[]).find(face => FREE_TEXT_FONTS[face].pdf === bundled.id);
    if (match) return match;
  }
  const plexName = primary.replace(/^[a-z]{6}\+/, '').replace(/^pdf hub /, '')
    .replace(/\s/g, '').replace(/-(regular|bold|italic|bolditalic)$/, '');
  if (plexName === 'ibmplexsans') return 'plexSans';
  if (plexName === 'ibmplexserif') return 'plexSerif';
  if (plexName === 'ibmplexmono') return 'plexMono';
  if (['times', 'times-roman', 'times new roman', 'georgia', 'cambria', 'serif'].includes(primary)) return 'serif';
  if (['courier', 'courier new', 'consolas', 'monaco', 'monospace'].includes(primary)) return 'mono';
  return 'sans';
}
