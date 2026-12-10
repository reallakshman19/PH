import type { PdfRect } from '../writer-v2/types';
import type { PageId } from '../pages/types';
import { createCorrectionLookup,getMatchingTargetCorrection,readingMatchesCorrection,blockCorrectionReading } from './ocrCorrectionOwnership';
import { resolveOcrSourcePageIndex } from './ocrPageSourceIndex';
import type { OcrCorrection,OcrCorrectionTargetType } from './ocrCorrections';
import type {
  OcrAnyBlock,
  OcrDocumentResult,
  OcrLine,
  OcrPageResult,
  OcrWord,
} from './types';
import { normalizeOcrText } from './types';

export type OcrSearchIndexSource =
  | 'ocrWord'
  | 'ocrLine'
  | 'ocrBlock'
  | 'ocrTableCell'
  | 'ocrCorrection';

export type OcrSearchCorrection = OcrCorrection;

export interface OcrSearchIndexItem {
  id: string;
  documentFingerprint: string;
  pageId?: PageId;
  pageIndex: number;
  source: OcrSearchIndexSource;
  targetId: string;
  text: string;
  normalizedText: string;
  confidence?: number;
  bbox?: PdfRect;
  blockType?: string;
}

export interface OcrSearchIndex {
  documentFingerprint: string;
  items: OcrSearchIndexItem[];
  builtAt: string;
}

export interface OcrSearchQuery {
  text: string;
  pageIndex?: number;
  source?: OcrSearchIndexSource;
  minConfidence?: number;
  maxConfidence?: number;
  limit?: number;
}

export interface OcrSearchMatch {
  item: OcrSearchIndexItem;
  score: number;
  ranges: Array<{
    start: number;
    end: number;
  }>;
}

export interface BuildOcrSearchIndexInput {
  document: OcrDocumentResult;
  corrections?: OcrSearchCorrection[];
  includeWords?: boolean;
  includeLines?: boolean;
  includeBlocks?: boolean;
  includeTableCells?: boolean;
  includeCorrections?: boolean;
  now?: string;
}

export function buildOcrSearchIndex(
  input: BuildOcrSearchIndexInput,
): OcrSearchIndex {
  const includeWords = input.includeWords ?? true;
  const includeLines = input.includeLines ?? true;
  const includeBlocks = input.includeBlocks ?? true;
  const includeTableCells = input.includeTableCells ?? true;
  const includeCorrections = input.includeCorrections ?? true;

  const relevant=(input.corrections??[]).filter(c=>c.documentFingerprint===input.document.documentFingerprint);
  const lookup=createCorrectionLookup(relevant),matched=new Map<string,OcrSearchCorrection>();
  const items: OcrSearchIndexItem[] = [];
  const docKey=input.document.documentFingerprint;
  for(const [index,raw] of input.document.pages.entries()){
    const pageIndex=resolveOcrSourcePageIndex(raw,index);
    const page=raw.pageIndex===pageIndex?raw:{...raw,pageIndex};
    const find=(id:string,type:OcrCorrectionTargetType,text:string)=>{
      if(!relevant.length)return undefined;
      const c=getMatchingTargetCorrection(lookup,docKey,pageIndex,id,type,page.pageId);
      if(!c||!readingMatchesCorrection(c,text))return undefined;
      matched.set(c.id,c);return c;
    };
    if(includeWords||includeCorrections&&relevant.length)for(const word of page.words??[]){
      const c=find(word.id,'word',word.text);
      if(includeWords)items.push(wordToSearchItem(docKey,page,word,c));
    }
    if(includeLines||includeCorrections&&relevant.length)for(const line of page.lines??[]){
      const c=find(line.id,'line',line.text);
      if(includeLines)items.push(lineToSearchItem(docKey,page,line,c));
    }
    for(const block of page.blocks){
      if(block.type!=='table'){
        if(includeBlocks||includeCorrections&&relevant.length){
          const c=find(block.id,'block',blockCorrectionReading(block));
          if(includeBlocks)items.push(blockToSearchItem(docKey,page,block,c));
        }
        continue;
      }
      // Table block corrections are searchable without fabricating a cell.
      if(includeCorrections&&relevant.length)find(block.id,'block',blockCorrectionReading(block));
      if(includeTableCells||includeCorrections&&relevant.length)for(const row of block.rows??[])for(const cell of row.cells){
        const correction=find(cell.id,'tableCell',cell.text);
        if(!includeTableCells)continue;
        const text=correction?.correctedText??cell.text;
        items.push({id:`ocr-table-cell:${pageIndex}:${cell.id}`,documentFingerprint:docKey,
          ...(page.pageId?{pageId:page.pageId}:{}),pageIndex,source:'ocrTableCell',targetId:cell.id,text,
          normalizedText:normalizeOcrText(text),confidence:cell.confidence,bbox:cell.bbox,blockType:'table'});
      }
    }
  }
  // Stale or orphaned correction records remain in project history, not in
  // the active search index as invented source readings.
  if(includeCorrections)for(const correction of matched.values())items.push(correctionToSearchItem(correction));

  return {
    documentFingerprint: input.document.documentFingerprint,
    items: dedupeSearchItems(items),
    builtAt: input.now ?? new Date().toISOString(),
  };
}

export function searchOcrIndex(
  index: OcrSearchIndex,
  query: OcrSearchQuery,
): OcrSearchMatch[] {
  const normalizedQuery = normalizeOcrText(query.text);

  if (!normalizedQuery) {
    return [];
  }

  const tokens = normalizedQuery.split(' ').filter(Boolean);
  const matches: OcrSearchMatch[] = [];

  for (const item of index.items) {
    if (query.pageIndex !== undefined && item.pageIndex !== query.pageIndex) {
      continue;
    }

    if (query.source && item.source !== query.source) {
      continue;
    }

    if (
      query.minConfidence !== undefined
      && (item.confidence ?? 1) < query.minConfidence
    ) {
      continue;
    }

    if (
      query.maxConfidence !== undefined
      && (item.confidence ?? 1) > query.maxConfidence
    ) {
      continue;
    }

    const ranges = findNormalizedRanges(item.normalizedText, normalizedQuery);

    if (ranges.length > 0) {
      matches.push({
        item,
        ranges,
        score: scoreExactMatch(item.normalizedText, normalizedQuery),
      });
      continue;
    }

    const tokenHitCount = tokens.filter((token) =>
      item.normalizedText.includes(token),
    ).length;

    if (tokenHitCount > 0) {
      matches.push({
        item,
        ranges: [],
        score: tokenHitCount / tokens.length,
      });
    }
  }

  matches.sort((a, b) => {
    const scoreDelta = b.score - a.score;
    if (scoreDelta !== 0) return scoreDelta;

    const pageDelta = a.item.pageIndex - b.item.pageIndex;
    if (pageDelta !== 0) return pageDelta;

    const ay = a.item.bbox?.y ?? 0;
    const by = b.item.bbox?.y ?? 0;
    const yDelta = by - ay;
    if (yDelta !== 0) return yDelta;

    const ax = a.item.bbox?.x ?? 0;
    const bx = b.item.bbox?.x ?? 0;
    return ax - bx;
  });

  return query.limit ? matches.slice(0, query.limit) : matches;
}

export function getOcrSearchItemsForPage(
  index: OcrSearchIndex,
  pageIndex: number,
): OcrSearchIndexItem[] {
  return index.items.filter((item) => item.pageIndex === pageIndex);
}

export function getLowConfidenceSearchItems(
  index: OcrSearchIndex,
  threshold = 0.7,
): OcrSearchIndexItem[] {
  return index.items.filter((item) =>
    item.confidence !== undefined && item.confidence < threshold,
  );
}

function wordToSearchItem(
  documentFingerprint: string,
  page: OcrPageResult,
  word: OcrWord,
  correction?: OcrSearchCorrection,
): OcrSearchIndexItem {
  const text = correction?.correctedText ?? word.text;

  return {
    id: `ocr-word:${page.pageIndex ?? 0}:${word.id}`,
    documentFingerprint,
    ...(page.pageId ? { pageId: page.pageId } : {}),
    pageIndex: page.pageIndex ?? 0,
    source: correction ? 'ocrCorrection' : 'ocrWord',
    targetId: word.id,
    text,
    normalizedText: normalizeOcrText(text),
    confidence: word.confidence,
    bbox: word.bbox,
  };
}

function lineToSearchItem(
  documentFingerprint: string,
  page: OcrPageResult,
  line: OcrLine,
  correction?: OcrSearchCorrection,
): OcrSearchIndexItem {
  const text = correction?.correctedText ?? line.text;

  return {
    id: `ocr-line:${page.pageIndex ?? 0}:${line.id}`,
    documentFingerprint,
    ...(page.pageId ? { pageId: page.pageId } : {}),
    pageIndex: page.pageIndex ?? 0,
    source: correction ? 'ocrCorrection' : 'ocrLine',
    targetId: line.id,
    text,
    normalizedText: normalizeOcrText(text),
    confidence: line.confidence,
    bbox: line.bbox,
  };
}

function blockToSearchItem(
  documentFingerprint: string,
  page: OcrPageResult,
  block: OcrAnyBlock,
  correction?: OcrSearchCorrection,
): OcrSearchIndexItem {
  const text = correction?.correctedText ?? blockCorrectionReading(block);

  return {
    id: `ocr-block:${page.pageIndex ?? 0}:${block.id}`,
    documentFingerprint,
    ...(page.pageId ? { pageId: page.pageId } : {}),
    pageIndex: page.pageIndex ?? 0,
    source: correction ? 'ocrCorrection' : 'ocrBlock',
    targetId: block.id,
    text,
    normalizedText: normalizeOcrText(text),
    confidence: block.confidence,
    bbox: block.bbox,
    blockType: block.type,
  };
}

function correctionToSearchItem(
  correction: OcrSearchCorrection,
): OcrSearchIndexItem {
  return {
    id: `ocr-correction:${correction.pageIndex}:${correction.id}`,
    documentFingerprint: correction.documentFingerprint,
    ...(correction.pageId ? { pageId: correction.pageId } : {}),
    pageIndex: correction.pageIndex,
    source: 'ocrCorrection',
    targetId: correction.targetId,
    text: correction.correctedText,
    normalizedText: normalizeOcrText(correction.correctedText),
    bbox: correction.bbox,
  };
}

function dedupeSearchItems(
  items: OcrSearchIndexItem[],
): OcrSearchIndexItem[] {
  const seen = new Set<string>();
  const result: OcrSearchIndexItem[] = [];

  for (const item of items) {
    const key = `${item.source}:${item.pageIndex}:${item.targetId}:${item.normalizedText}`;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    result.push(item);
  }

  return result;
}

function findNormalizedRanges(
  normalizedText: string,
  normalizedQuery: string,
): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let cursor = 0;

  while (cursor < normalizedText.length) {
    const index = normalizedText.indexOf(normalizedQuery, cursor);

    if (index === -1) {
      break;
    }

    ranges.push({
      start: index,
      end: index + normalizedQuery.length,
    });

    cursor = index + normalizedQuery.length;
  }

  return ranges;
}

function scoreExactMatch(
  normalizedText: string,
  normalizedQuery: string,
): number {
  if (normalizedText === normalizedQuery) {
    return 1;
  }

  if (normalizedText.startsWith(normalizedQuery)) {
    return 0.95;
  }

  return 0.9;
}
