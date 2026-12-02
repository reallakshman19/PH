import type { PdfRect } from '../../writer-v2/types';

export interface AnswerGridRead {
  text: string;
  confidence: number;
  bbox: PdfRect;
}

export interface AnswerGridCellRead extends AnswerGridRead {
  column: number;
  top: number;
}

export interface AnswerGridSection {
  heading: AnswerGridRead;
  rows: AnswerGridRead[][];
}

export function parseAnswerPair(text: string): { number: number; letter: string } | null {
  const match = /^(\d{1,3})[\s.,:)]*([a-d])[\s.,:)]*$/iu.exec(text.normalize('NFKC').trim());
  return match ? { number: Number(match[1]), letter: match[2].toLowerCase() } : null;
}

export function canonicalAnswerHeading(text: string): string | null {
  const compact = text.normalize('NFKC').toUpperCase().replace(/\s+/gu, '');
  if (compact === 'ARCHIVES' || compact === 'ANSWERS') return compact;
  const level = /^[LI]EVEL([IVXLCDM]{1,6})$/u.exec(compact);
  return level ? 'LEVEL ' + level[1] : null;
}

export function splitAnswerGridColumn(cells: AnswerGridCellRead[]): [AnswerGridCellRead[], AnswerGridCellRead[]] | null {
  const sorted = [...cells].sort((a, b) => a.top - b.top);
  if (sorted.length < 4) return null;
  let split = 0;
  let largestGap = 0;
  const gaps: number[] = [];
  for (let row = 1; row < sorted.length; row += 1) {
    const gap = sorted[row].top - sorted[row - 1].top;
    gaps.push(gap);
    if (gap > largestGap) {
      largestGap = gap;
      split = row;
    }
  }
  gaps.sort((a, b) => a - b);
  if (!split || largestGap < gaps[Math.floor(gaps.length / 2)] * 1.6) return null;
  return [sorted.slice(0, split), sorted.slice(split)];
}

export function assembleAnswerGrid(cells: AnswerGridCellRead[], headings: AnswerGridRead[]):
  AnswerGridSection[] | null {
  const columnCount = 1 + cells.reduce((largest, cell) => Math.max(largest, cell.column), -1);
  if (columnCount < 4 || columnCount > 16 || headings.length !== 2) return null;
  if (!headings.every(({ text }) => canonicalAnswerHeading(text))) return null;
  const sections: AnswerGridSection[] = headings.map((heading) => ({
    heading: { ...heading, text: canonicalAnswerHeading(heading.text) ?? heading.text },
    rows: [],
  }));
  if (sections[0].heading.text === sections[1].heading.text) return null;

  for (let column = 0; column < columnCount; column += 1) {
    const columnSections = splitAnswerGridColumn(cells.filter((cell) => cell.column === column));
    if (!columnSections) return null;
    for (const [sectionIndex, entries] of columnSections.entries()) {
      const rows = sections[sectionIndex].rows;
      const answers = column === 0 ? entries.slice(1) : entries;
      if (answers.length === 0 || (column === 0 && parseAnswerPair(entries[0].text))) return null;
      for (const [row, cell] of answers.entries()) {
        const answer = parseAnswerPair(cell.text);
        const expectedNumber = row * columnCount + column + 1;
        if (!answer || answer.number !== expectedNumber || cell.confidence < 0.55) return null;
        rows[row] ??= [];
        if (rows[row].length !== column) return null;
        rows[row].push({ ...cell, text: answer.number + '. ' + answer.letter + '.' });
      }
    }
  }
  if (sections.some(({ rows }) => rows.length < 2
    || rows.slice(0, -1).some((row) => row.length !== columnCount))) return null;
  return sections;
}
