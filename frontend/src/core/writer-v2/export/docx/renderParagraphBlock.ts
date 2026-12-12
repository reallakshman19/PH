import {
  AlignmentType,
  Math as WordMath,
  MathRun,
  LineRuleType,
  Paragraph,
  TabStopType,
} from 'docx';
import type { PortableParagraphBlock, PortableTextAlignment } from './types';
import type { WriterParagraphTypography } from '../richTextRenderer';
import { ptToTwip, ptToHalfPoints } from './docxUnits';
import {renderNativeMathSpans} from './renderNativeMathSpans';

export function renderParagraphBlock(block: PortableParagraphBlock, keepNext?: boolean,pageBreakBefore?:boolean,physicalCell?:boolean): Paragraph {
  // An empty cell still has a Word paragraph mark. Use its existing run
  // typography instead of the document default, which can inflate a measured
  // row. Do not fabricate a style, change text, or constrain editable growth.
  const empty = physicalCell && !block.equationText && block.children.length===1 &&
    block.children[0].text==='' ? block.children[0].style : undefined;
  return new Paragraph({
    ...(empty?.fontFamily && Number.isFinite(empty.fontSize) && empty.fontSize!>0
      ? {run:{font:empty.fontFamily,size:ptToHalfPoints(empty.fontSize!),bold:empty.bold,italics:empty.italic}} : {}),
    alignment: toDocxAlignment(block.alignment),
    ...(block.direction==='rtl'?{bidirectional:true}:{}),
    keepNext,
    ...(pageBreakBefore?{pageBreakBefore:true}:{}),
    ...docxParagraphTypography(block.typography, { after: 120 }, block.indent,block.sourceRightIndent,block.sourceLineMinimum),
    children: block.equationText ? [new WordMath({children:[new MathRun(block.equationText)]})] : renderNativeMathSpans(block.children,block.sourceMath),
  });
}

export function toDocxAlignment(
  alignment: PortableTextAlignment | undefined,
): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  if (alignment === 'center') return AlignmentType.CENTER;
  if (alignment === 'right') return AlignmentType.RIGHT;
  if (alignment === 'justify') return AlignmentType.JUSTIFIED;
  if (alignment === 'left') return AlignmentType.LEFT;
  return undefined;
}

export function docxParagraphTypography(typography: WriterParagraphTypography | undefined, fallback: { before?: number; after: number }, indent = 0,sourceRightIndent?:number,sourceLineMinimum?:boolean) {
  const t = typography ?? {} as Partial<WriterParagraphTypography>;
  const left = indent * 360 + ptToTwip(t.left ?? 0);
  const first = (t.firstLine ?? 0) < 0 && left > 0 ? 0 : 1;
  return {
    ...(t.tabStops ? {
      tabStops: t.tabStops.map(({ position, alignment, leader }) => ({
        type: alignment,
        position: Math.round(position * 20),
        leader: leader === 'none' ? undefined : leader,
      })),
    } : t.tabInterval === undefined ? {} : {
      tabStops: Array.from({ length: 16 }, (_, index) => ({
        type: TabStopType.LEFT,
        position: left + ptToTwip(t.tabInterval! * (index + first)),
      })),
    }),
    indent: indent || t.left !== undefined || t.right !== undefined || t.firstLine !== undefined
      ? {
          left,
          right: sourceRightIndent!==undefined&&Number.isFinite(sourceRightIndent)?Math.round(sourceRightIndent*20):t.right === undefined ? undefined : ptToTwip(t.right),
          firstLine: t.firstLine !== undefined && t.firstLine >= 0 ? ptToTwip(t.firstLine) : undefined,
          hanging: t.firstLine !== undefined && t.firstLine < 0 ? ptToTwip(-t.firstLine) : undefined,
        }
      : undefined,
    spacing: {
      before: t.before === undefined ? fallback.before : ptToTwip(t.before),
      after: t.after === undefined ? fallback.after : ptToTwip(t.after),
      line: t.linePoints !== undefined ? ptToTwip(t.linePoints) : t.line === undefined ? undefined : Math.round(240 * t.line),
      lineRule: t.linePoints !== undefined ? (sourceLineMinimum?LineRuleType.AT_LEAST:LineRuleType.EXACT) : t.line === undefined ? undefined : LineRuleType.AUTO,
    },
  };
}
