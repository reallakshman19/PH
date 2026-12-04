import type { WriterTableCellStyle } from '../types';
import { compactRuns, runsFor, type RunStyle, type TextRun } from '../../../../packages/table-pro/src/content.js';
import { flowCell, type FontMetrics } from '../../../../packages/table-pro/src/document-layout.js';
import { ptToPx, pxToPt } from '../../../../packages/table-pro/src/writer-adapter.js';

export function writerRunDefaults(style: WriterTableCellStyle, fallbackSize = 9): RunStyle {
  return {
    fontFamily: style.fontFamily, size: ptToPx(style.fontSize ?? fallbackSize),
    color: style.textColor, bold: style.bold, italic: style.italic,
    underline: style.underline, strikethrough: style.strikethrough,
  };
}
export function resolvedWriterRuns(text: string, runs: TextRun[] | undefined, style: WriterTableCellStyle, fallbackSize = 9): TextRun[] {
  const defaults = writerRunDefaults(style, fallbackSize);
  return runsFor(text, runs).map(run => ({ ...defaults, ...run }));
}
export function joinWriterRuns(parts: readonly { text: string; runs?: TextRun[]; style: WriterTableCellStyle }[]): TextRun[] {
  return compactRuns(parts.filter(p => p.text !== '').flatMap((p, i) => [
    ...(i ? [{ text: '\n' }] : []), ...resolvedWriterRuns(p.text, p.runs, p.style),
  ]));
}
export interface WriterCellTextLayout {
  heightPt: number;
  scale: number;
  parts: { run: TextRun; xPt: number; yPt: number; widthPt: number; sizePt: number; lineHeightPt: number }[];
}
/** One wrapping/placement algorithm, with host font metrics. Fixed overlays fit
 * all text in their authored bounds; unbounded height measures a flow row. */
export function layoutWriterCellText(input: {
  text: string; runs?: TextRun[]; style: WriterTableCellStyle;
  widthPt: number; heightPt?: number; fallbackSize?: number; metrics?: FontMetrics;
}): WriterCellTextLayout {
  const { text, runs, style } = input;
  const width = Math.max(.01, ptToPx(input.widthPt));
  const padding = Math.min(width / 4, Math.max(0, ptToPx(style.padding ?? 4)));
  const flow = flowCell({ id:'cell', rowId:'r', columnId:'c', rowSpan:1, colSpan:1,
    text, runs: resolvedWriterRuns(text, runs, style, input.fallbackSize),
    style: { padding } }, width, input.metrics);
  const naturalWidth = flow.lines.reduce((max, line) => Math.max(max, line.width + 2 * padding), width);
  const height = input.heightPt === undefined ? flow.height : Math.max(.01, ptToPx(input.heightPt));
  const scale = Math.min(1, width / naturalWidth, height / flow.height);
  const v = Math.max(0, height - flow.height * scale) * (style.verticalAlign === 'middle' ? .5 : style.verticalAlign === 'bottom' ? 1 : 0);
  const parts: WriterCellTextLayout['parts'] = [];
  for (const line of flow.lines) {
    const available = Math.max(0, width - 2 * padding * scale - line.width * scale);
    const x = available * (style.alignment === 'center' ? .5 : style.alignment === 'right' ? 1 : 0);
    const gaps = line.parts.filter(p => /^\s+$/u.test(p.run.text)).length;
    const justify = style.alignment === 'justify' && line !== flow.lines.at(-1) && gaps > 0;
    let extra = 0;
    for (const part of line.parts) {
      const offset = part.run.script === 'super' ? 0 : part.run.script === 'sub'
        ? line.height * .32 : Math.max(0, (line.height - part.size) / 2);
      parts.push({
        run: part.run, xPt: pxToPt((padding + part.x) * scale + x + extra),
        yPt: pxToPt(v + (line.y + offset) * scale),
        widthPt: pxToPt(part.width * scale), sizePt: pxToPt(part.size * scale),
        lineHeightPt: pxToPt(line.height * scale),
      });
      if (justify && /^\s+$/u.test(part.run.text)) extra += available / gaps;
    }
  }
  return { heightPt: pxToPt(flow.height), scale, parts };
}
