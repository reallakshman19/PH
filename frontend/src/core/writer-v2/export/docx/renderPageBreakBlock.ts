import {
  PageBreak,
  Paragraph,
  LineRuleType,
} from 'docx';

export function renderPageBreakBlock(): Paragraph {
  return new Paragraph({
    // A structural page break has no visible line of prose. Do not reserve
    // the default font-height line after a nearly full source table.
    spacing: { before: 0, after: 0, line: 1, lineRule: LineRuleType.EXACT },
    children: [
      new PageBreak(),
    ],
  });
}
