import {
  HeadingLevel,
  Paragraph,
} from 'docx';
import type { PortableHeadingBlock } from './types';
import { renderInlineTextRuns } from './renderTextRuns';
import { docxParagraphTypography, toDocxAlignment } from './renderParagraphBlock';

export function renderHeadingBlock(block: PortableHeadingBlock,pageBreakBefore?:boolean): Paragraph {
  return new Paragraph({
    heading: toDocxHeading(block.tag),
    ...(pageBreakBefore?{pageBreakBefore:true}:{}),
    alignment: toDocxAlignment(block.alignment),
    ...(block.direction==='rtl'?{bidirectional:true}:{}),
    ...docxParagraphTypography(block.typography, { before: 160, after: 120 },0,block.sourceRightIndent,block.sourceLineMinimum),
    children: renderInlineTextRuns(block.children),
  });
}

function toDocxHeading(tag: PortableHeadingBlock['tag']): (typeof HeadingLevel)[keyof typeof HeadingLevel] {
  if (tag === 'h1') return HeadingLevel.HEADING_1;
  if (tag === 'h2') return HeadingLevel.HEADING_2;
  if (tag === 'h4') return HeadingLevel.HEADING_4;
  if (tag === 'h5') return HeadingLevel.HEADING_5;
  if (tag === 'h6') return HeadingLevel.HEADING_6;
  return HeadingLevel.HEADING_3;
}
