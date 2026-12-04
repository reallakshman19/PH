export const DEFAULT_STAMP_SIZE = { width: 150, height: 36 } as const;

export function fitStampFontSize(
  unitTextWidth: number,
  width: number,
  height: number,
  preferredSize: number = 14,
): number {
  const preferred = Math.max(8, Math.min(36, preferredSize));
  return Math.min(preferred, (height - 6) * 0.8, (width - 8) / Math.max(unitTextWidth, 0.01));
}

export async function validateDefaultStampWording(value: unknown, fontSize: number | undefined): Promise<string> {
  const wording = typeof value === 'string' ? value.trim() : '';
  if (!wording || /[\r\n\t]/.test(wording)) throw new Error('Enter one line of stamp wording.');
  // Reject an overlong value before loading font metrics. Even the narrowest
  // printable character would overflow the default stamp at this length.
  if (wording.length > 512) throw new Error('This wording is too long for the default stamp size.');

  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  let unitTextWidth: number;
  try {
    font.encodeText(wording);
    unitTextWidth = font.widthOfTextAtSize(wording, 1);
  } catch {
    throw new Error('The PDF stamp font does not support one or more characters in this wording.');
  }
  const { width, height } = DEFAULT_STAMP_SIZE;
  const preferred = Math.max(8, Math.min(36, fontSize ?? 14));
  if (fitStampFontSize(unitTextWidth, width, height, preferred) < 4 || unitTextWidth * preferred > width - 8) {
    throw new Error('Shorten the wording or reduce the font size to fit the default stamp.');
  }
  return wording;
}
