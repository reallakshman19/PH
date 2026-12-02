// Use families that have matching PDF Base 14 faces, not arbitrary local fonts.
export const FREE_TEXT_FONTS = {
  sans: { label: 'Helvetica', css: 'Helvetica, Arial, sans-serif', pdf: 'Helvetica' },
  serif: { label: 'Times New Roman', css: 'Times New Roman, Times, serif', pdf: 'Times-Roman' },
  mono: { label: 'Courier New', css: 'Courier New, Courier, monospace', pdf: 'Courier' },
} as const;

export type FreeTextFace = keyof typeof FREE_TEXT_FONTS;
export const MIN_FREE_TEXT_FONT_SIZE = 6;
export const MAX_FREE_TEXT_FONT_SIZE = 144;

export function freeTextFace(family?: string): FreeTextFace {
  const primary = (family ?? '').split(',')[0].replace(/["']/g, '').trim().toLowerCase();
  if (['times', 'times-roman', 'times new roman', 'georgia', 'cambria', 'serif'].includes(primary)) return 'serif';
  if (['courier', 'courier new', 'consolas', 'monaco', 'monospace'].includes(primary)) return 'mono';
  return 'sans';
}
