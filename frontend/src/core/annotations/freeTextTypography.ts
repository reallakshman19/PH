// Each choice has a matching PDF face. The Plex browser families are separate
// from the application's UI font so the preview uses the exact embeddable face.
export const FREE_TEXT_FONTS = {
  sans: { label: 'Helvetica', css: 'Helvetica, Arial, sans-serif', pdf: 'Helvetica' },
  serif: { label: 'Times New Roman', css: 'Times New Roman, Times, serif', pdf: 'Times-Roman' },
  mono: { label: 'Courier New', css: 'Courier New, Courier, monospace', pdf: 'Courier' },
  plexSans: { label: 'IBM Plex Sans', css: '"PDF Hub IBM Plex Sans", sans-serif', pdf: 'IBMPlexSans' },
  plexSerif: { label: 'IBM Plex Serif', css: '"PDF Hub IBM Plex Serif", serif', pdf: 'IBMPlexSerif' },
  plexMono: { label: 'IBM Plex Mono', css: '"PDF Hub IBM Plex Mono", monospace', pdf: 'IBMPlexMono' },
} as const;

export type FreeTextFace = keyof typeof FREE_TEXT_FONTS;
export type EditablePdfFontFamily = (typeof FREE_TEXT_FONTS)[FreeTextFace]['pdf'];
export const NATIVE_REPLACEMENT_FONTS = ['Helvetica', 'Times-Roman', 'Courier'] as const;
export const MIN_FREE_TEXT_FONT_SIZE = 6;
export const MAX_FREE_TEXT_FONT_SIZE = 144;

export function isEditablePdfFontFamily(value: unknown): value is EditablePdfFontFamily {
  return Object.values(FREE_TEXT_FONTS).some((font) => font.pdf === value);
}

export function isEmbeddedEditorFont(face: FreeTextFace): face is 'plexSans' | 'plexSerif' | 'plexMono' {
  return face === 'plexSans' || face === 'plexSerif' || face === 'plexMono';
}

export function freeTextFace(family?: string): FreeTextFace {
  const primary = (family ?? '').split(',')[0].replace(/["']/g, '').trim().toLowerCase();
  const plexName = primary.replace(/^[a-z]{6}\+/, '').replace(/^pdf hub /, '')
    .replace(/\s/g, '').replace(/-(regular|bold|italic|bolditalic)$/, '');
  if (plexName === 'ibmplexsans') return 'plexSans';
  if (plexName === 'ibmplexserif') return 'plexSerif';
  if (plexName === 'ibmplexmono') return 'plexMono';
  if (['times', 'times-roman', 'times new roman', 'georgia', 'cambria', 'serif'].includes(primary)) return 'serif';
  if (['courier', 'courier new', 'consolas', 'monaco', 'monospace'].includes(primary)) return 'mono';
  return 'sans';
}
