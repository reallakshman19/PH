import { createCorrectionLookup,getMatchingTargetCorrection,readingMatchesCorrection,blockCorrectionReading,correctedEquationEvidence } from './ocrCorrectionOwnership';
import { correctedCellWordReading } from './ocrCellWordCorrection';
import { editNativeTextRuns } from './nativeOcrTextRuns';
import { resolveOcrSourcePageIndex } from './ocrPageSourceIndex';
import { editRuns } from '../../../packages/table-pro/src/content.js';
import type { PdfRect } from '../writer-v2/types';
import type { PageId } from '../pages/types';
import type {
  OcrDocumentResult,
  OcrDiagnostic,
  OcrPageResult,
} from './types';
import {
  isRectInsidePage,
  normalizeOcrText,
} from './types';

export type OcrCorrectionTargetType =
  | 'word'
  | 'line'
  | 'block'
  | 'tableCell';

export interface OcrCorrection {
  id: string;
  documentFingerprint: string;
  pageId?: PageId;
  pageIndex: number;
  targetId: string;
  targetType: OcrCorrectionTargetType;
  originalText: string;
  correctedText: string;
  bbox: PdfRect;
  createdAt: string;
  updatedAt: string;
}

export interface CreateOcrCorrectionInput {
  id: string;
  documentFingerprint: string;
  pageId?: PageId;
  pageIndex: number;
  targetId: string;
  targetType: OcrCorrectionTargetType;
  originalText: string;
  correctedText: string;
  bbox: PdfRect;
  now?: string;
}

export interface OcrCorrectionValidationResult {
  valid: boolean;
  diagnostics: OcrDiagnostic[];
}

export interface OcrCorrectionState {
  corrections: OcrCorrection[];
}

export type OcrCorrectionAction =
  | {
      type: 'UPSERT_OCR_CORRECTION';
      correction: OcrCorrection;
    }
  | {
      type: 'DELETE_OCR_CORRECTION';
      correctionId: string;
    }
  | {
      type: 'DELETE_OCR_CORRECTION_FOR_TARGET';
      documentFingerprint: string;
      pageIndex: number;
      targetId: string;
    }
  | {
      type: 'CLEAR_OCR_CORRECTIONS_FOR_DOCUMENT';
      documentFingerprint: string;
    };

export function createOcrCorrection(
  input: CreateOcrCorrectionInput,
): OcrCorrection {
  const now = input.now ?? new Date().toISOString();

  return {
    id: input.id,
    documentFingerprint: input.documentFingerprint,
    ...(input.pageId ? { pageId: input.pageId } : {}),
    pageIndex: input.pageIndex,
    targetId: input.targetId,
    targetType: input.targetType,
    originalText: input.originalText,
    correctedText: input.correctedText,
    bbox: input.bbox,
    createdAt: now,
    updatedAt: now,
  };
}

export function validateOcrCorrection(
  correction: OcrCorrection,
  page?: Pick<OcrPageResult, 'width' | 'height' | 'pageIndex'>,
): OcrCorrectionValidationResult {
  const diagnostics: OcrDiagnostic[] = [];

  if (!correction.id) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_RESULT',
      pageIndex: correction.pageIndex,
      message: 'OCR correction has missing id.',
    });
  }

  if (!correction.documentFingerprint) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_RESULT',
      pageIndex: correction.pageIndex,
      targetId: correction.targetId,
      message: 'OCR correction has missing documentFingerprint.',
    });
  }

  if (!correction.targetId) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_RESULT',
      pageIndex: correction.pageIndex,
      message: 'OCR correction has missing targetId.',
    });
  }

  if (!correction.correctedText.trim()) {
    diagnostics.push({
      level: 'warning',
      code: 'EMPTY_TEXT',
      pageIndex: correction.pageIndex,
      targetId: correction.targetId,
      message: 'OCR correction has empty corrected text.',
    });
  }

  if (page) {
    if (page.pageIndex !== correction.pageIndex) {
      diagnostics.push({
        level: 'error',
        code: 'INVALID_OCR_RESULT',
        pageIndex: correction.pageIndex,
        targetId: correction.targetId,
        message: 'OCR correction pageIndex does not match supplied page.',
      });
    }

    if (!isRectInsidePage(correction.bbox, page)) {
      diagnostics.push({
        level: 'error',
        code: 'OUT_OF_PAGE_BBOX',
        pageIndex: correction.pageIndex,
        targetId: correction.targetId,
        message: 'OCR correction bbox is outside page bounds.',
      });
    }
  }

  return {
    valid: !diagnostics.some((diagnostic) => diagnostic.level === 'error'),
    diagnostics,
  };
}

export function createOcrCorrectionState(
  corrections: OcrCorrection[] = [],
): OcrCorrectionState {
  return {
    corrections: [...corrections],
  };
}

export function ocrCorrectionReducer(
  state: OcrCorrectionState,
  action: OcrCorrectionAction,
): OcrCorrectionState {
  if (action.type === 'UPSERT_OCR_CORRECTION') {
    return {
      corrections: upsertOcrCorrection(
        state.corrections,
        action.correction,
      ),
    };
  }

  if (action.type === 'DELETE_OCR_CORRECTION') {
    return {
      corrections: state.corrections.filter(
        (correction) => correction.id !== action.correctionId,
      ),
    };
  }

  if (action.type === 'DELETE_OCR_CORRECTION_FOR_TARGET') {
    return {
      corrections: state.corrections.filter((correction) =>
        !isSameCorrectionTarget(correction, action),
      ),
    };
  }

  if (action.type === 'CLEAR_OCR_CORRECTIONS_FOR_DOCUMENT') {
    return {
      corrections: state.corrections.filter(
        (correction) =>
          correction.documentFingerprint !== action.documentFingerprint,
      ),
    };
  }

  return state;
}

export function upsertOcrCorrection(
  corrections: OcrCorrection[],
  next: OcrCorrection,
): OcrCorrection[] {
  const existingIndex = corrections.findIndex((correction) =>
    correction.id === next.id || (isSameCorrectionTarget(correction, next)
      && correction.targetType===next.targetType && (!correction.pageId||!next.pageId||correction.pageId===next.pageId)),
  );

  if (existingIndex === -1) {
    return [...corrections, next];
  }

  const existing = corrections[existingIndex]!;

  return corrections.map((correction, index) => {
    if (index !== existingIndex) return correction;

    return {
      ...existing,
      ...next,
      id: existing.id,
      createdAt: existing.createdAt,
      originalText: existing.originalText,
      updatedAt: next.updatedAt,
    };
  });
}

export function getOcrCorrectionForTarget(
  corrections: OcrCorrection[],
  input: {
    documentFingerprint: string;
    pageIndex: number;
    targetId: string;
  },
): OcrCorrection | null {
  return corrections.find((correction) =>
    isSameCorrectionTarget(correction, input),
  ) ?? null;
}

export function deleteOcrCorrectionForTarget(
  corrections: OcrCorrection[],
  input: {
    documentFingerprint: string;
    pageIndex: number;
    targetId: string;
  },
): OcrCorrection[] {
  return corrections.filter((correction) =>
    !isSameCorrectionTarget(correction, input),
  );
}

export function applyOcrCorrectionText(
  originalText: string,
  correction: OcrCorrection | null | undefined,
): string {
  return correction?.correctedText ?? originalText;
}

/**
 * Returns a derived OCR result with corrected text applied.
 * Does not mutate the raw OCR result.
 */
export function applyOcrCorrectionsToDocument(
  document: OcrDocumentResult,
  corrections: OcrCorrection[],
): OcrDocumentResult {
  const relevant=corrections.filter(c=>c.documentFingerprint===document.documentFingerprint);
  const correctionsByTarget = createCorrectionLookup(relevant);
  const correctedPageIndexes=new Set(relevant.map(c=>c.pageIndex));
  const applied = new Map<string,OcrCorrection>();

  const pages = document.pages.map((page, arrayIndex) => {
    const pageIndex = resolveOcrSourcePageIndex(page,arrayIndex);
    // Unaffected pages are immutable input evidence. Keep their word/line
    // and valid table collections rather than allocating duplicate maps and
    // cell wrappers merely to discover there are no relevant corrections.
    if(!correctedPageIndexes.has(pageIndex)){
      const needsLegacyTableNormalization=page.blocks.some(block=>block.type==='table'&&(!block.rows||block.rows.some(row=>!row.cells)));
      if(!needsLegacyTableNormalization)return {...page,words:page.words??[],lines:page.lines??[],diagnostics:page.diagnostics??[]};
    }
    const pageApplied=new Map<string,OcrCorrection>();
    const stale:OcrDiagnostic[]=[];
    const matching=(targetId:string,type:OcrCorrectionTargetType,text:string)=>{
      const c=getMatchingTargetCorrection(correctionsByTarget,document.documentFingerprint,pageIndex,targetId,type,page.pageId);
      if(c&&!readingMatchesCorrection(c,text)){stale.push({level:'warning',code:'INVALID_OCR_RESULT',pageIndex,targetId,correctionId:c.id,message:'Saved correction no longer matches the source reading; original reading retained for review.'});return undefined;}
      if(c){pageApplied.set(c.id,c);applied.set(c.id,c);}return c;
    };
    const rawWords = page.words ?? [];
    const rawLines = page.lines ?? [];
    const rawBlocks = page.blocks ?? [];

    const correctedWordOriginals = new Map<string, string>();
    const correctedWordsById = new Map<string, string>();

    const words = rawWords.map((word) => {
      const correction = matching(word.id,'word',word.text);

      if (!correction) return word;

      correctedWordOriginals.set(word.id, word.text);
      correctedWordsById.set(word.id, correction.correctedText);
      return {
        ...word,
        text: correction.correctedText,
        normalizedText: normalizeOcrText(correction.correctedText),
      };
    });

    const updatedWordById = new Map(words.map((word) => [word.id, word]));
    const rawWordById = new Map(rawWords.map((word) => [word.id, word]));
    const explicitLineCorrections = new Map<string, OcrCorrection>();
    const correctedLineOriginals = new Map<string, string>();
    const correctedLinesById = new Map<string, string>();

    const lines = rawLines.map((line, lineIdx) => {
      const explicitLineCorrection = matching(line.id,'line',line.text);
      if (explicitLineCorrection) {
        explicitLineCorrections.set(line.id, explicitLineCorrection);
        correctedLineOriginals.set(line.id, line.text);
        correctedLinesById.set(line.id, explicitLineCorrection.correctedText);
        return {
          ...line,
          text: explicitLineCorrection.correctedText,
        };
      }

      const lineWordIds = line.wordIds ?? [];
      const childCorrectedWordIds = lineWordIds.filter((wid) => correctedWordsById.has(wid));
      if (childCorrectedWordIds.length === 0) {
        return line;
      }

      const rawWordTexts = lineWordIds
        .map((wid) => rawWordById.get(wid)?.text)
        .filter((t): t is string => typeof t === 'string');
      const updatedWordTexts = lineWordIds
        .map((wid) => updatedWordById.get(wid)?.text)
        .filter((t): t is string => typeof t === 'string');

      let nextLineText = rawLines[lineIdx]?.text ?? line.text;
      if (
        rawWordTexts.length > 0
        && updatedWordTexts.length === rawWordTexts.length
        && normalizeInlineWs(rawWordTexts.join(' ')) === normalizeInlineWs(line.text)
      ) {
        nextLineText = updatedWordTexts.join(' ');
      } else {
        for (const wid of childCorrectedWordIds) {
          const orig = correctedWordOriginals.get(wid);
          const next = correctedWordsById.get(wid);
          if (orig && next !== undefined) {
            nextLineText = replaceTokenOnce(nextLineText, orig, next);
          }
        }
      }

      if (nextLineText !== line.text) {
        correctedLineOriginals.set(line.id, line.text);
        correctedLinesById.set(line.id, nextLineText);
        return {
          ...line,
          text: nextLineText,
        };
      }
      return line;
    });

    const rawLineById = new Map(rawLines.map((line) => [line.id, line]));
    const updatedLineById = new Map(lines.map((line) => [line.id, line]));

    const cellOwnerCounts=new Map<string,number>();
    for(const block of rawBlocks)if(block.type==='table')for(const row of block.rows??[])for(const cell of row.cells??[])
      for(const id of cell.sourceRunIds??cell.wordIds??[])cellOwnerCounts.set(id,(cellOwnerCounts.get(id)??0)+1);
    const uniqueCellWords=new Set([...cellOwnerCounts].filter(([,count])=>count===1).map(([id])=>id));
    const blocks = rawBlocks.map((block) => {
      const originalReading=blockCorrectionReading(block);
      const correction = matching(block.id,'block',originalReading);

      if (block.type === 'table') {
        let changed=false;
        const rows=(block.rows??[]).map(row=>({...row,cells:(row.cells??[]).map(cell=>{
          const cellCorrection=matching(cell.id,'tableCell',cell.text);
          const text=cellCorrection?.correctedText??correctedCellWordReading(cell,rawWordById,updatedWordById,uniqueCellWords);
          if(text===undefined||text===cell.text)return cell;
          changed=true;
          return {...cell,text,...(cell.runs?{runs:editRuns(cell.text,cell.runs,text)}:{})};
        })}));
        return {...block,rows,text:correction?.correctedText??(changed?rows.map(row=>row.cells.map(cell=>cell.text).join('\t')).join('\n'):block.text)};
      }

      // Explicit block correction always takes precedence over reconstructed lines or words
      if (correction) {
        return {
          ...block,
          text: correction.correctedText,
          ...correctedEquationEvidence(block,correction.correctedText),
          ...(block.nativeTextRuns?{nativeTextRuns:editNativeTextRuns(originalReading,block.nativeTextRuns,correction.correctedText)}:{}),
        };
      }

      const blockLineIds = block.lineIds ?? [];
      const blockWordIds = block.wordIds ?? [];
      const hasLineUpdates = blockLineIds.some((lid) => correctedLinesById.has(lid));
      const hasWordUpdates = blockWordIds.some((wid) => correctedWordsById.has(wid));

      if (!hasLineUpdates && !hasWordUpdates) {
        return block;
      }

      let nextBlockText = originalReading;
      const rawJoinedLines = blockLineIds
        .map((lid) => rawLineById.get(lid)?.text)
        .filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
      const updatedJoinedLines = blockLineIds
        .map((lid) => updatedLineById.get(lid)?.text)
        .filter((t): t is string => typeof t === 'string' && t.trim().length > 0);

      if (
        rawJoinedLines.length > 0
        && updatedJoinedLines.length === rawJoinedLines.length
        && normalizeInlineWs(rawJoinedLines.join(' ')) === normalizeInlineWs(nextBlockText)
      ) {
        const separator = /\r?\n/.test(nextBlockText) ? '\n' : ' ';
        nextBlockText = updatedJoinedLines.join(separator);
      } else {
        for (const lid of blockLineIds) {
          const orig = correctedLineOriginals.get(lid);
          const next = correctedLinesById.get(lid);
          if (orig && next !== undefined) {
            nextBlockText = replaceTokenOnce(nextBlockText, orig, next);
          }
        }
        for (const wid of blockWordIds) {
          const orig = correctedWordOriginals.get(wid);
          const next = correctedWordsById.get(wid);
          if (orig && next !== undefined) {
            nextBlockText = replaceTokenOnce(nextBlockText, orig, next);
          }
        }
      }

      if (nextBlockText === originalReading) {
        return block;
      }

      return {
        ...block,
        text: nextBlockText,
        ...correctedEquationEvidence(block,nextBlockText),
        ...(block.nativeTextRuns?{nativeTextRuns:editNativeTextRuns(originalReading,block.nativeTextRuns,nextBlockText)}:{}),
      };
    });

    const appliedDiagnostics: OcrDiagnostic[] = [...pageApplied.values()]
      .map((correction) => ({
        level: 'info',
        code: 'CORRECTION_APPLIED',
        pageIndex: correction.pageIndex,
        targetId: correction.targetId,
        correctionId: correction.id,
        correctionTargetType: correction.targetType,
        message: 'OCR correction was applied to derived OCR result.',
      }));

    return {
      ...page,
      words,
      lines,
      blocks,
      diagnostics: [
        ...(page.diagnostics ?? []),
        ...appliedDiagnostics,
        ...stale,
      ],
    };
  });

  return {
    ...document,
    pages,
    diagnostics: [
      ...document.diagnostics,
      ...[...applied.values()].map((correction) => ({
        level: 'info' as const,
        code: 'CORRECTION_APPLIED' as const,
        pageIndex: correction.pageIndex,
        targetId: correction.targetId,
        correctionId: correction.id,
        correctionTargetType: correction.targetType,
        message: 'OCR correction was applied to document result.',
      })),
    ],
  };
}

function normalizeInlineWs(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function replaceTokenOnce(haystack: string, needle: string, replacement: string): string {
  if (!needle) return haystack;
  const idx = haystack.indexOf(needle);
  if (idx === -1) return haystack;
  return `${haystack.slice(0, idx)}${replacement}${haystack.slice(idx + needle.length)}`;
}

function isSameCorrectionTarget(
  a: {
    documentFingerprint: string;
    pageIndex: number;
    targetId: string;
  },
  b: {
    documentFingerprint: string;
    pageIndex: number;
    targetId: string;
  },
): boolean {
  return a.documentFingerprint === b.documentFingerprint
    && a.pageIndex === b.pageIndex
    && a.targetId === b.targetId;
}
