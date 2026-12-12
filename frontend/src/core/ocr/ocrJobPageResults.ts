import type {OcrAffineTransform,OcrDocumentResult,OcrPageResult,OcrDiagnostic} from './types';
import type {OcrProfileId} from './ocrProfiles';
import {cloneOcrAffineTransform} from './ocrViewportGeometry';

export function createEmptyOcrDocumentResult(input: {
  documentFingerprint: string;
  engineId: string;
  profileId: OcrProfileId;
  createdAt?: string;
}): OcrDocumentResult {
  return {
    documentFingerprint: input.documentFingerprint,
    createdAt: input.createdAt ?? new Date().toISOString(),
    engineId: input.engineId,
    profileId: input.profileId,
    pages: [],
    diagnostics: [],
  };
}

export function createKnownBlankPageResult(input: {
  pageIndex: number;
  width: number;
  height: number;
  viewportTransform?: OcrAffineTransform;
}): OcrPageResult {
  const viewportTransform = cloneOcrAffineTransform(input.viewportTransform);
  return {
    pageIndex: input.pageIndex,
    pageNumber: input.pageIndex + 1,
    status: 'complete',
    ...(viewportTransform ? { viewportTransform } : {}),
    pageType: 'bornDigital',
    orientationDeg: 0,
    languageHints: ['eng'],
    width: input.width,
    height: input.height,
    isBlankPage: true,
    words: [],
    lines: [],
    blocks: [],
    diagnostics: [
      {
        level: 'info',
        code: 'PAGE_KNOWN_BLANK',
        pageIndex: input.pageIndex,
        message: 'PDF page has no visible text, vector, or image content.',
      },
    ],
  };
}

export function createSkippedPageResult(input: {
  pageIndex: number;
  width: number;
  height: number;
  profileId: string;
  diagnostics: OcrDiagnostic[];
  nativePageResult?: OcrPageResult;
  isBlank?: boolean;
  viewportTransform?: OcrAffineTransform;
}): OcrPageResult {
  if (input.isBlank) {
    return createKnownBlankPageResult({
      pageIndex: input.pageIndex,
      width: input.width,
      height: input.height,
      viewportTransform: input.viewportTransform,
    });
  }

  if (input.nativePageResult && ((input.nativePageResult.words?.length??0)>0||input.nativePageResult.blocks.length>0||
      (input.nativePageResult.nativeStoredReadingReferences?.length??0)>0||(input.nativePageResult.sourceImageRegions?.length??0)>0)) {
    const viewportTransform = cloneOcrAffineTransform(
      input.nativePageResult.viewportTransform ?? input.viewportTransform,
    );
    return {
      ...input.nativePageResult,
      ...(viewportTransform ? { viewportTransform } : {}),
      pageIndex: input.pageIndex,
      pageNumber: input.pageIndex + 1,
      diagnostics: [
        ...input.diagnostics,
        ...(input.nativePageResult.diagnostics ?? []),
      ],
    };
  }

  const viewportTransform = cloneOcrAffineTransform(input.viewportTransform);
  return {
    pageIndex: input.pageIndex,
    pageNumber: input.pageIndex + 1,
    status: 'skipped',
    ...(viewportTransform ? { viewportTransform } : {}),
    pageType: 'bornDigital',
    orientationDeg: 0,
    languageHints: ['eng'],
    width: input.width,
    height: input.height,
    words: [],
    lines: [],
    blocks: [],
    diagnostics: input.diagnostics,
  };
}

export function createFailedPageResult(input: {
  pageIndex: number;
  width: number;
  height: number;
  message: string;
  viewportTransform?: OcrAffineTransform;
}): OcrPageResult {
  const viewportTransform = cloneOcrAffineTransform(input.viewportTransform);
  return {
    pageIndex: input.pageIndex,
    pageNumber: input.pageIndex + 1,
    status: 'failed',
    ...(viewportTransform ? { viewportTransform } : {}),
    pageType: 'unknown',
    orientationDeg: 0,
    languageHints: [],
    width: input.width,
    height: input.height,
    words: [],
    lines: [],
    blocks: [],
    diagnostics: [
      {
        level: 'error',
        code: 'OCR_ENGINE_FAILED',
        pageIndex: input.pageIndex,
        message: input.message,
      },
    ],
  };
}

