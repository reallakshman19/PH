import type { OcrRecognitionSettings } from './ocrAreaProcessing';

import { assertOcrOutput } from './ocrOutputPolicy';
import { hasUsableOcrPageText } from './ocrCoverage';
import type {
  OcrAffineTransform,
  OcrDocumentResult,
  OcrPageResult,
  OcrDiagnostic,
} from './types';
import { mergeMixedOcrPage } from './ocrMixedPageResult';
import { cloneOcrAffineTransform } from './ocrViewportGeometry';
import type {
  OcrEngine,
  OcrEnginePageInput,
  OcrEngineRegistry,
} from './engines/ocrEngineContract';
import {
  createQueuedOcrJob,
  updateOcrJobProgress,
  type OcrJob,
  type OcrJobStatus,
} from './ocrJobTypes';
import {
  runOcrPreflight,
  type OcrPreflightResult,
} from './ocrPreflight';
import { getOcrProfile, type OcrProfileId } from './ocrProfiles';
import { defaultOcrEngineRegistry,resolveOcrEngineCandidates } from './engines/ocrEngineRegistry';

export interface OcrJobRunnerPageInput extends OcrEnginePageInput {
  imageCount?: number;
  vectorObjectCount?: number;
  detectedGridLikeRegions?: number;
  detectedFormFields?: number;
  detectedLargeImages?: number;
  detectedTitleBlockLikeRegions?: number;
}

export interface RunOcrJobInput {
  id: string;
  documentFingerprint: string;
  engineId?: string;
  requestedProfileId?: OcrProfileId;
  languageHints?: readonly string[];
  recognition?: OcrRecognitionSettings;
  forceOcr?: boolean;
  selectedPageIndexes?: number[];
  pages: OcrJobRunnerPageInput[];
  registry?: OcrEngineRegistry;
  fallbackEngineIds?:readonly string[];
  now?: string;

  /**
   * Optional cancellation signal.
   */
  signal?: AbortSignal;

  /**
   * Progress callback for UI/job store integration.
   */
  onProgress?: (snapshot: OcrJobRunnerSnapshot) => void;
}

export interface OcrJobRunnerSnapshot {
  job: OcrJob;
  partialResult: OcrDocumentResult;
  preflight: OcrPreflightResult;
  message?: string;
}

export interface OcrJobRunnerResult {
  job: OcrJob;
  result: OcrDocumentResult;
  preflight: OcrPreflightResult;
}

export class OcrJobCancelledError extends Error {
  constructor() {
    super('OCR job was cancelled.');
    this.name = 'OcrJobCancelledError';
  }
}

export async function runOcrJob(
  input: RunOcrJobInput,
): Promise<OcrJobRunnerResult> {
  const forceOcr = input.forceOcr || input.requestedProfileId === 'force-ocr';
  const isTest = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
  const defaultEngine = isTest ? 'mock' : 'tesseract-js';
  const registry = input.registry ?? defaultOcrEngineRegistry;
  const requestedEngineId=input.engineId??defaultEngine;
  const engines=resolveOcrEngineCandidates(registry,requestedEngineId,input.fallbackEngineIds);
  const engineId=engines[0]?.id??requestedEngineId;

  const preflight = runOcrPreflight({
    documentFingerprint: input.documentFingerprint,
    pages: input.pages.map((page) => ({
      pageIndex: page.pageIndex,
      width: page.width,
      height: page.height,
      embeddedTextLength: page.embeddedTextLength,
      nativeTextOnly: page.nativePageResult?.pageType === 'bornDigital',
      imageCount: page.nativePageResult?.pageType === 'mixed' ? Math.max(1, page.imageCount ?? 0) : page.imageCount,
      vectorObjectCount: page.vectorObjectCount,
      detectedGridLikeRegions: page.detectedGridLikeRegions,
      detectedFormFields: page.detectedFormFields,
      detectedLargeImages: page.detectedLargeImages,
      detectedTitleBlockLikeRegions: page.detectedTitleBlockLikeRegions,
    })),
    requestedProfileId: input.requestedProfileId,
    forceOcr,
    selectedPageIndexes: input.selectedPageIndexes,
  });

  // Preserve the former first-match semantics for duplicate input indexes.
  const pagesByIndex=new Map<number,OcrJobRunnerPageInput>();
  for(const page of input.pages)if(!pagesByIndex.has(page.pageIndex))pagesByIndex.set(page.pageIndex,page);
  const decisionsByIndex=new Map(preflight.pageDecisions.map(decision=>[decision.pageIndex,decision]));

  let job = createQueuedOcrJob({
    id: input.id,
    documentFingerprint: input.documentFingerprint,
    engineId,
    profileId: input.requestedProfileId ?? 'clean-scan',
    pageIndexes: preflight.queuedPageIndexes,
    now: input.now,
  });

  const result = createEmptyOcrDocumentResult({
    documentFingerprint: input.documentFingerprint,
    engineId,
    profileId: input.requestedProfileId ?? 'clean-scan',
    createdAt: input.now,
  });
  if(engineId!==requestedEngineId)result.diagnostics.push({level:'warning',code:'OCR_ENGINE_FAILED',message:'Requested engine '+requestedEngineId+' unavailable; using '+engineId+'.'});

  if (!engines.length) {
    const failedJob = updateOcrJobProgress(job, {
      status: 'failed',
      errorMessage: `OCR engine not found: ${engineId}`,
      now: input.now,
    });

    return {
      job: failedJob,
      result: {
        ...result,
        diagnostics: [
          ...result.diagnostics,
          {
            level: 'error',
            code: 'OCR_ENGINE_FAILED',
            message: `OCR engine not found: ${engineId}`,
          },
        ],
      },
      preflight,
    };
  }

  if (preflight.queuedPageIndexes.length === 0) {
    const completedJob = updateOcrJobProgress(job, {
      status: 'completed',
      now: input.now,
    });

    const skippedResult: OcrDocumentResult = {
      ...result,
      pages: preflight.pageDecisions
        .filter((decision) => !decision.shouldQueue)
        .map((decision) => {
          const targetPage = pagesByIndex.get(decision.pageIndex);
          return createSkippedPageResult({
            pageIndex: decision.pageIndex,
            width: targetPage?.width ?? 0,
            height: targetPage?.height ?? 0,
            profileId: decision.profile.id,
            diagnostics: decision.diagnostics,
            nativePageResult: targetPage?.nativePageResult,
            isBlank: targetPage?.isBlank,
          });
        }),
      diagnostics: [
        ...result.diagnostics,
        ...preflight.diagnostics,
      ],
    };

    emitProgress(input.onProgress, {
      job: completedJob,
      partialResult: skippedResult,
      preflight,
    });

    return {
      job: completedJob,
      result: skippedResult,
      preflight,
    };
  }

  job = updateOcrJobProgress(job, {
    status: 'running',
    now: input.now,
  });

  emitProgress(input.onProgress, {
    job,
    partialResult: result,
    preflight,
  });

  const completedPages: OcrPageResult[] = [];
  const documentDiagnostics: OcrDiagnostic[] = [...result.diagnostics,...preflight.diagnostics];

  for (const pageIndex of preflight.queuedPageIndexes) {
    throwIfCancelled(input.signal);

    const page = pagesByIndex.get(pageIndex);

    if (!page) {
      documentDiagnostics.push({
        level: 'error',
        code: 'OCR_ENGINE_FAILED',
        pageIndex,
        message: `Page input not found for OCR pageIndex ${pageIndex}.`,
      });

      job = updateOcrJobProgress(job, {
        status: 'partial',
        failedPages: (job.progress?.failedPages ?? 0) + 1,
        currentPageIndex: pageIndex,
        now: input.now,
      });

      emitProgress(input.onProgress, {
        job,
        partialResult: {
          ...result,
          pages: completedPages,
          diagnostics: documentDiagnostics,
        },
        preflight,
      });

      continue;
    }

    job = updateOcrJobProgress(job, {
      status: 'running',
      currentPageIndex: pageIndex,
      now: input.now,
    });

    emitProgress(input.onProgress, {
      job,
      partialResult: {
        ...result,
        pages: completedPages,
        diagnostics: documentDiagnostics,
      },
      preflight,
    });

    const decision = decisionsByIndex.get(pageIndex);

    const profile = decision?.profile ?? getOcrProfile(input.requestedProfileId ?? 'clean-scan');

    try {
      const mixed = !forceOcr && page.nativePageResult?.pageType === 'mixed' ? page.nativePageResult : undefined;
      const pageResult =
        page.isBlank && !forceOcr
          ? createKnownBlankPageResult({
              pageIndex,
              width: page.width,
              height: page.height,
              viewportTransform: page.viewportTransform,
            })
          : page.nativePageResult && !mixed && !forceOcr
            ? createSkippedPageResult({
                pageIndex,
                width: page.width,
                height: page.height,
                profileId: profile.id,
                diagnostics: decision?.diagnostics ?? [],
                nativePageResult: page.nativePageResult,
                isBlank: page.isBlank,
                viewportTransform: page.viewportTransform,
              })
            : await recognizeSinglePage({
                engines,
                diagnostics:documentDiagnostics,
                documentFingerprint: input.documentFingerprint,
                page,
                profileId: profile.id,
                languageHints: input.languageHints,
                recognition: input.recognition,
                signal: input.signal,
              });
      throwIfCancelled(input.signal);

      completedPages.push(mixed ? mergeMixedOcrPage(mixed, pageResult) : pageResult);

      job = updateOcrJobProgress(job, {
        status: 'running',
        completedPages: (job.progress?.completedPages ?? 0) + 1,
        currentPageIndex: pageIndex,
        now: input.now,
      });

      emitProgress(input.onProgress, {
        job,
        partialResult: {
          ...result,
          pages: completedPages,
          diagnostics: documentDiagnostics,
        },
        preflight,
      });
    } catch (error) {
      throwIfCancelled(input.signal);
      if (error instanceof OcrJobCancelledError) {
        throw error;
      }

      documentDiagnostics.push({
        level: 'error',
        code: 'OCR_ENGINE_FAILED',
        pageIndex,
        message: error instanceof Error
          ? error.message
          : 'Unknown OCR page recognition failure.',
      });

      const failedPage = createFailedPageResult({
          pageIndex,
          width: page.width,
          height: page.height,
          viewportTransform: page.viewportTransform,
          message: error instanceof Error
            ? error.message
            : 'Unknown OCR page recognition failure.',
      });
      completedPages.push(!forceOcr && page.nativePageResult?.pageType === 'mixed'
        ? mergeMixedOcrPage(page.nativePageResult, failedPage)
        : failedPage);

      job = updateOcrJobProgress(job, {
        status: 'partial',
        failedPages: (job.progress?.failedPages ?? 0) + 1,
        currentPageIndex: pageIndex,
        now: input.now,
      });

      emitProgress(input.onProgress, {
        job,
        partialResult: {
          ...result,
          pages: completedPages,
          diagnostics: documentDiagnostics,
        },
        preflight,
      });
    }
  }

  const finalStatus=finalJobStatus(job)==='completed'&&completedPages.some(page=>page.status==='partial')?'partial':finalJobStatus(job);

  const finalJob = updateOcrJobProgress(job, {
    status: finalStatus,
    currentPageIndex: undefined,
    now: input.now,
  });

  const finalResult: OcrDocumentResult = {
    ...result,
    pages: sortPagesByIndex([
      ...completedPages,
      ...preflight.pageDecisions
        .filter((decision) => !decision.shouldQueue)
        .map((decision) => {
          const targetPage = pagesByIndex.get(decision.pageIndex);
          return createSkippedPageResult({
            pageIndex: decision.pageIndex,
            width: targetPage?.width ?? 0,
            height: targetPage?.height ?? 0,
            profileId: decision.profile.id,
            diagnostics: decision.diagnostics,
            nativePageResult: targetPage?.nativePageResult,
            isBlank: targetPage?.isBlank,
            viewportTransform: targetPage?.viewportTransform,
          });
        }),
    ]),
    diagnostics: documentDiagnostics,
  };

  emitProgress(input.onProgress, {
    job: finalJob,
    partialResult: finalResult,
    preflight,
  });

  return {
    job: finalJob,
    result: finalResult,
    preflight,
  };
}

async function recognizeSinglePage(input: {
  engines: OcrEngine[];
  diagnostics: OcrDiagnostic[];
  documentFingerprint: string;
  page: OcrJobRunnerPageInput;
  profileId: OcrProfileId;
  languageHints?: readonly string[];
  recognition?: OcrRecognitionSettings;
  signal?: AbortSignal;
}): Promise<OcrPageResult> {
  const warnings:OcrDiagnostic[]=[];
  let lastError:unknown;
  for(const engine of input.engines){
    try{
      throwIfCancelled(input.signal);
      const doc=await engine.recognize({documentFingerprint:input.documentFingerprint,
        profile:getOcrProfile(input.profileId,input.languageHints,input.recognition),pages:[input.page],abortSignal:input.signal});
      throwIfCancelled(input.signal);
      assertOcrOutput(doc);
      if(doc.documentFingerprint!==input.documentFingerprint)throw new Error('OCR result belongs to another document.');
      const page=doc.pages.find(p=>p.pageIndex===input.page.pageIndex);
      if(!page)throw new Error('OCR engine returned no page result for pageIndex '+input.page.pageIndex+'.');
      const failure=[...(page.diagnostics??[]),...doc.diagnostics].find(d=>d.level==='error'&&d.code==='OCR_ENGINE_FAILED'&&(d.pageIndex===undefined||d.pageIndex===input.page.pageIndex));
      const usable=hasUsableOcrPageText(page);
      const incomplete=Boolean(failure||!['complete','success','partial'].includes(page.status)||page.status==='partial'&&!usable);
      if(incomplete&&!usable)throw new Error(failure?.message??'OCR recognition did not finish: '+page.status);
      if(engine!==input.engines[0])warnings.push({level:'warning',code:'OCR_ENGINE_FAILED',pageIndex:input.page.pageIndex,message:'Page recovered using '+doc.engineId+'.'});
      if(incomplete)warnings.push({level:'warning',code:'OCR_ENGINE_FAILED',pageIndex:input.page.pageIndex,message:'Available partial reading retained: '+(failure?.message??page.status)});
      input.diagnostics.push(...warnings);
      const viewport=cloneOcrAffineTransform(input.page.viewportTransform);
      return {...page,...(incomplete?{status:'partial' as const}:{}),...(!page.viewportTransform&&viewport&&page.geometryProvenance==='pdf-user-space-v2'?{viewportTransform:viewport}:{}),
        diagnostics:[...(page.diagnostics??[]),...warnings]};
    }catch(cause){
      throwIfCancelled(input.signal);lastError=cause;
      warnings.push({level:'warning',code:'OCR_ENGINE_FAILED',pageIndex:input.page.pageIndex,message:engine.id+': '+String(cause)});
    }
  }
  input.diagnostics.push(...warnings);
  throw lastError??new Error('No OCR engine available.');
}

function createEmptyOcrDocumentResult(input: {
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

function createKnownBlankPageResult(input: {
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

function createSkippedPageResult(input: {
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

  if (input.nativePageResult && Array.isArray(input.nativePageResult.words) && input.nativePageResult.words.length > 0) {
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

function createFailedPageResult(input: {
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

function finalJobStatus(job: OcrJob): OcrJobStatus {
  const failed = job.progress?.failedPages ?? 0;
  const completed = job.progress?.completedPages ?? 0;

  if (failed > 0 && completed > 0) {
    return 'partial';
  }

  if (failed > 0) {
    return 'failed';
  }

  return 'completed';
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new OcrJobCancelledError();
  }
}

function emitProgress(
  callback: RunOcrJobInput['onProgress'],
  snapshot: OcrJobRunnerSnapshot,
): void {
  callback?.(snapshot);
}


function sortPagesByIndex(
  pages: OcrPageResult[],
): OcrPageResult[] {
  return [...pages].sort((a, b) => (a.pageIndex ?? 0) - (b.pageIndex ?? 0));
}
