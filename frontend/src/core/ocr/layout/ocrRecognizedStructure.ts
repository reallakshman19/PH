import type { OcrAffineTransform, OcrAnyBlock, OcrLine, OcrWord } from '../types';
import { detectOcrTables } from '../tables/ocrTableDetector';
import { unionBoundingBoxes } from '../search/ocrSearchIndexEngine';
import { detectOcrEquationCandidates } from './ocrEquationCandidates';

export function structureRecognizedOcrPage(input: {
  pageIndex: number;
  width: number;
  height: number;
  words: OcrWord[];
  lines: OcrLine[];
  blocks?: OcrAnyBlock[];
  detectTables: boolean;
  minTableRows?: number;
  coordinateOrigin?: 'top-left' | 'bottom-left';
  viewportTransform?: OcrAffineTransform;
}): OcrAnyBlock[] {
  const tables = input.detectTables ? detectOcrTables({
    words: input.words, lines: input.lines, pageWidth: input.width, pageHeight: input.height,
    pageIndex: input.pageIndex, coordinateOrigin: input.coordinateOrigin, minRows: input.minTableRows, viewportTransform:input.viewportTransform,
  }) : [];
  const tableWordIds = new Set(tables.flatMap(({ wordIds }) => wordIds ?? []));
  const equations = detectOcrEquationCandidates({
    pageIndex: input.pageIndex, words: input.words, lines: input.lines, tableWordIds,
    orientation: input.coordinateOrigin,
    viewportTransform: input.viewportTransform,
  });
  const claimed = new Set([...tableWordIds, ...equations.flatMap(({ wordIds }) => wordIds ?? [])]);
  const sourceBlocks = input.blocks ?? [];
  if (!claimed.size) return [...sourceBlocks, ...equations, ...tables];

  const wordsById = new Map(input.words.map((word) => [word.id, word]));
  const linesById = new Map(input.lines.map((line) => [line.id, line]));
  const prose = sourceBlocks.flatMap((block) => {
    if (!block.wordIds?.some((id) => claimed.has(id))) return [block];
    const wordIds = block.wordIds.filter((id) => !claimed.has(id));
    if (!wordIds.length) return [];
    const lineIds = (block.lineIds ?? []).filter((id) => {
      const line = linesById.get(id);
      return !line || !line.wordIds.length || line.wordIds.some((wordId) => !claimed.has(wordId));
    });
    const retained=wordIds.flatMap(id=>wordsById.get(id)??[]);
    const text = retained.map(word=>word.text).filter(Boolean).join(' ');
    const rect=retained.length===1?{...retained[0].bbox}:retained.length?unionBoundingBoxes(retained.map(word=>word.bbox)):block.rect;
    return [{ ...block, wordIds, lineIds, text,rect,bbox:rect,nativeTextRuns:undefined }];
  });
  return [...prose, ...equations, ...tables];
}
