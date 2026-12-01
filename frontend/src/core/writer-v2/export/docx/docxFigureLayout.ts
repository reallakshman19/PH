import type { WriterPageSetupV2 } from '../../types';
import { writerFooterAppearance, WRITER_FOOTER_MIN_BOTTOM_MARGIN } from '../../writerRunningFooter';
import { WRITER_HEADER_MIN_TOP_MARGIN } from '../../writerRunningHeader';

export const FIGURE_CAPTION_FONT_PT = 9;
export const FIGURE_CAPTION_LINE_PT = 12;
const INCH_PT = 72;
const PX_PER_PT = 96 / INCH_PT;

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

export function layoutDocxFigure(input: {
  pageSetup?: WriterPageSetupV2;
  requestedWidth?: number | 'inherit';
  requestedHeight?: number | 'inherit';
  intrinsic: { width: number; height: number };
  caption: string;
}) {
  const { pageSetup, intrinsic } = input;
  const footer = writerFooterAppearance(pageSetup);
  const top = Math.max(pageSetup?.marginTop ?? 72, pageSetup?.runningHeader ? WRITER_HEADER_MIN_TOP_MARGIN : 0);
  const bottom = Math.max(pageSetup?.marginBottom ?? 72, footer.text || footer.pageNumbers ? WRITER_FOOTER_MIN_BOTTOM_MARGIN : 0);
  const bodyWidth = (pageSetup?.width ?? 612) - (pageSetup?.marginLeft ?? 72) - (pageSetup?.marginRight ?? 72);
  const bodyHeight = (pageSetup?.height ?? 792) - top - bottom;
  if (![bodyWidth, bodyHeight, intrinsic.width, intrinsic.height].every(positive)) throw new Error('Figure or page dimensions are invalid.');

  // A generous per-character allowance for font substitution when estimating
  // caption lines. The exported caption still wraps naturally in Word.
  const charsPerLine = Math.floor((bodyWidth - 4) / FIGURE_CAPTION_LINE_PT);
  if (input.caption && charsPerLine < 1) throw new Error('The page is too narrow for the figure caption.');
  let captionLines = 0;
  if (input.caption) {
    if (input.caption.length > 4000) throw new Error('The figure caption is too long. Move the extra text into the body.');
    for (const paragraph of input.caption.split('\n')) {
      let used = 0;
      let lines = 1;
      for (const token of paragraph.match(/[^ \t]+|[ \t]+/g) ?? []) {
        const length = [...token].reduce((n, char) => n + (char === '\t' ? 6 : 1), 0);
        if (used && used + length > charsPerLine) { lines++; used = 0; }
        lines += Math.floor((length - 1) / charsPerLine);
        used += (length - 1) % charsPerLine + 1;
      }
      captionLines += lines;
    }
  }
  const heightForImage = bodyHeight - (input.caption ? 24 + captionLines * FIGURE_CAPTION_LINE_PT : 18);
  if (heightForImage < 8) throw new Error('The figure and caption cannot fit on one page. Shorten the caption or increase the printable page height.');
  const width = positive(input.requestedWidth) ? input.requestedWidth : undefined;
  const height = positive(input.requestedHeight) ? input.requestedHeight : undefined;
  const ratio = intrinsic.width / intrinsic.height;
  // When just one dimension is authored, the other is derived from the
  // original. A width+height pair is a bounding box, never a stretch target.
  const naturalWidth = width ?? (height !== undefined ? height * ratio : intrinsic.width / PX_PER_PT);
  const naturalHeight = naturalWidth / ratio;
  const scale = Math.min(1, bodyWidth / naturalWidth, heightForImage / naturalHeight,
    height !== undefined ? height / naturalHeight : 1);
  const targetW = Math.floor(naturalWidth * scale * PX_PER_PT);
  const targetH = Math.floor(naturalHeight * scale * PX_PER_PT);
  if (targetW < 1 || targetH < 1) throw new Error('The figure would be too small to render at its original proportions.');
  return { width: targetW, height: targetH };
}
