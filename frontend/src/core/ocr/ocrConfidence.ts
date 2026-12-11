import type { OcrDocumentResult, OcrPageResult, OcrWord } from './types';
import {resolveOcrSourcePageIndex} from './ocrPageSourceIndex';
import type { PageId } from '../pages/types';

export type OcrConfidenceBand =
  | 'high'
  | 'medium'
  | 'low'
  | 'unknown';

export interface OcrConfidenceThresholds {
  high: number;
  medium: number;
}

export interface OcrConfidenceSummary {
  totalWords: number;
  highConfidenceWords: number;
  mediumConfidenceWords: number;
  lowConfidenceWords: number;
  averageConfidence: number;
  lowestConfidence?: number;
  highestConfidence?: number;
}

export interface OcrLowConfidenceWord {
  pageId?: PageId;
  pageIndex: number;
  word: OcrWord;
  band: OcrConfidenceBand;
  reviewReason?:string;
}

export const DEFAULT_OCR_CONFIDENCE_THRESHOLDS: OcrConfidenceThresholds = {
  high: 0.9,
  medium: 0.7,
};

export function getOcrConfidenceBand(
  confidence: number | undefined,
  thresholds: OcrConfidenceThresholds = DEFAULT_OCR_CONFIDENCE_THRESHOLDS,
): OcrConfidenceBand {
  if (confidence === undefined || !Number.isFinite(confidence)) {
    return 'unknown';
  }

  if (confidence >= thresholds.high) {
    return 'high';
  }

  if (confidence >= thresholds.medium) {
    return 'medium';
  }

  return 'low';
}

export function getOcrConfidenceClassName(
  band: OcrConfidenceBand,
): string {
  if (band === 'high') return 'ocr-confidence-high';
  if (band === 'medium') return 'ocr-confidence-medium';
  if (band === 'low') return 'ocr-confidence-low';
  return 'ocr-confidence-unknown';
}

export function getOcrConfidenceColor(
  band: OcrConfidenceBand,
): string {
  if (band === 'high') return '#16A34A';
  if (band === 'medium') return '#F59E0B';
  if (band === 'low') return '#DC2626';
  return '#64748B';
}

export function summarizeOcrPageConfidence(
  page: OcrPageResult,
  thresholds: OcrConfidenceThresholds = DEFAULT_OCR_CONFIDENCE_THRESHOLDS,
): OcrConfidenceSummary {
  return summarizeWords(page.words ?? [], thresholds);
}

export function summarizeOcrDocumentConfidence(
  document: OcrDocumentResult,
  thresholds: OcrConfidenceThresholds = DEFAULT_OCR_CONFIDENCE_THRESHOLDS,
): OcrConfidenceSummary {
  return summarizeWords(
    document.pages.flatMap((page) => page.words ?? []),
    thresholds,
  );
}

export function collectLowConfidenceWords(
  document: OcrDocumentResult,
  threshold = DEFAULT_OCR_CONFIDENCE_THRESHOLDS.medium,
): OcrLowConfidenceWord[] {
  const result: OcrLowConfidenceWord[] = [];

  for (const page of document.pages) {
    const words = page.words ?? [];
    for (const word of words) {
      if (word.confidence < threshold) {
        result.push({
          ...(page.pageId ? { pageId: page.pageId } : {}),
          pageIndex: page.pageIndex ?? (page.pageNumber - 1),
          word,
          band: getOcrConfidenceBand(word.confidence),
        });
      }
    }
  }

  result.sort((a, b) => {
    const pageDelta = a.pageIndex - b.pageIndex;
    if (pageDelta !== 0) return pageDelta;

    const yDelta = b.word.bbox.y - a.word.bbox.y;
    if (yDelta !== 0) return yDelta;

    return a.word.bbox.x - b.word.bbox.x;
  });

  return result;
}

function summarizeWords(
  words: OcrWord[],
  thresholds: OcrConfidenceThresholds,
): OcrConfidenceSummary {
  if (words.length === 0) {
    return {
      totalWords: 0,
      highConfidenceWords: 0,
      mediumConfidenceWords: 0,
      lowConfidenceWords: 0,
      averageConfidence: 0,
    };
  }

  let highConfidenceWords = 0;
  let mediumConfidenceWords = 0;
  let lowConfidenceWords = 0;
  let totalConfidence = 0;
  let lowestConfidence = Number.POSITIVE_INFINITY;
  let highestConfidence = Number.NEGATIVE_INFINITY;

  for (const word of words) {
    const confidence = clampConfidence(word.confidence);
    const band = getOcrConfidenceBand(confidence, thresholds);

    if (band === 'high') {
      highConfidenceWords += 1;
    } else if (band === 'medium') {
      mediumConfidenceWords += 1;
    } else {
      lowConfidenceWords += 1;
    }

    totalConfidence += confidence;
    lowestConfidence = Math.min(lowestConfidence, confidence);
    highestConfidence = Math.max(highestConfidence, confidence);
  }

  return {
    totalWords: words.length,
    highConfidenceWords,
    mediumConfidenceWords,
    lowConfidenceWords,
    averageConfidence: roundConfidence(totalConfidence / words.length),
    lowestConfidence: roundConfidence(lowestConfidence),
    highestConfidence: roundConfidence(highestConfidence),
  };
}

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function roundConfidence(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Physical script proposals remain reviewable independent of confidence. */
export function collectMeasuredScriptReviews(document:OcrDocumentResult):OcrLowConfidenceWord[]{
 return document.pages.flatMap((page,index)=>(page.words??[]).filter(word=>word.engineeringScriptAlternative?.originalText===word.text&&word.engineeringScriptAlternative.text!==word.text).map(word=>({pageId:page.pageId,pageIndex:page.pageIndex??(Number.isSafeInteger(page.pageNumber)?page.pageNumber-1:index),word,band:getOcrConfidenceBand(word.confidence)})));
}

/** Retain diagnostic word ownership across corrections without presenting
 * an old alternate for a changed reading. Page-scoped IDs are not global. */
export function collectEngineeringLiteralReviews(document:OcrDocumentResult,raw:OcrDocumentResult|null):OcrLowConfidenceWord[]{
 if(raw?.documentFingerprint!==document.documentFingerprint)return [];
 const rawPages=new Map<number,OcrPageResult[]>();
 raw.pages.forEach((page,i)=>{const key=resolveOcrSourcePageIndex(page,i);const values=rawPages.get(key)??[];values.push(page);rawPages.set(key,values);});
 const currentCounts=new Map<number,number>();document.pages.forEach((page,i)=>{const key=resolveOcrSourcePageIndex(page,i);currentCounts.set(key,(currentCounts.get(key)??0)+1);});
 return document.pages.flatMap((page,i)=>{
  const pageIndex=resolveOcrSourcePageIndex(page,i),orig=rawPages.get(pageIndex);
  if(orig?.length!==1||currentCounts.get(pageIndex)!==1||orig[0].pageId!==page.pageId)return [];
  const byId=new Map<string,OcrWord[]>();for(const word of orig[0].words??[]){const values=byId.get(word.id)??[];values.push(word);byId.set(word.id,values);}
  const diagnostics=[...(orig[0].diagnostics??[]),...raw.diagnostics.filter(d=>d.pageIndex===pageIndex)];
  const reasons=new Map(diagnostics.filter(d=>d.code==='OCR_ENGINEERING_LITERAL_REVIEW'&&d.targetId&&(d.pageIndex===undefined||d.pageIndex===pageIndex)).map(d=>[d.targetId!,d.message]));
  const counts=new Map<string,number>();for(const word of page.words??[])counts.set(word.id,(counts.get(word.id)??0)+1);
  return (page.words??[]).flatMap(word=>{
   const original=byId.get(word.id),reviewReason=reasons.get(word.id);
   if(!reviewReason||original?.length!==1||counts.get(word.id)!==1||word.text!==original[0].text||word.pageIndex!==pageIndex||original[0].pageIndex!==pageIndex||word.pageId!==original[0].pageId||JSON.stringify(word.bbox)!==JSON.stringify(original[0].bbox))return [];
   return [{pageIndex,pageId:page.pageId,word,band:getOcrConfidenceBand(word.confidence),reviewReason}];
  });
 });
}
