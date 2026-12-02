import {
  PageBreak,
  Paragraph,
} from 'docx';

export function renderPageBreakBlock(): Paragraph {
  return new Paragraph({
    spacing: { before: 0, after: 0 },
    children: [
      new PageBreak(),
    ],
  });
}
