import type { OcrRecognitionSettings } from './ocrAreaProcessing';
import type { OcrEnginePageInput } from './engines/ocrEngineContract';
import type { OcrProfileId } from './ocrProfiles';
import type { OcrDocumentResult, OcrPageResult } from './types';
import { assertOcrOutput, canRunOcrEngine } from './ocrOutputPolicy';
import type { OcrJobRunnerSnapshot } from './ocrJobRunner';
import type { OcrWorkerClient } from './workers/ocrWorkerClient';
import type { OcrRasterWorkerClient } from './workers/ocrRasterWorkerClient';
import {
  rasterizeForOcrWithOptionalWorker,
  rasterWorkerProgressToMessage,
} from './ocrWorkerRasterBridge';
import {
  runWorkerOcrJob,
} from './ocrWorkerJobRunner';
import {
  runOcrJob,
} from './ocrJobRunner';
import type { OcrPreprocessingOptions } from './preprocessing/ocrImagePreprocessor';

export type OcrPipelineMode =
  | 'main'
  | 'worker-ocr'
  | 'worker-raster-worker-ocr';

export interface OcrPipelineModeOption {
  id: OcrPipelineMode;
  label: string;
  description: string;
  usesWorkerRaster: boolean;
  usesWorkerOcr: boolean;
  recommendedFor: string;
}

export const OCR_PIPELINE_MODE_OPTIONS: OcrPipelineModeOption[] = [
  {
    id: 'main',
    label: 'Main thread',
    description: 'Rasterize and run OCR on the main thread. Best for debugging and fallback.',
    usesWorkerRaster: false,
    usesWorkerOcr: false,
    recommendedFor: 'Small files, tests, and fallback.',
  },
  {
    id: 'worker-ocr',
    label: 'Worker OCR',
    description: 'Rasterize on the main thread, then run OCR recognition in a worker.',
    usesWorkerRaster: false,
    usesWorkerOcr: true,
    recommendedFor: 'Medium PDFs where OCR recognition is the bottleneck.',
  },
  {
    id: 'worker-raster-worker-ocr',
    label: 'Worker raster + OCR',
    description: 'Rasterize PDF pages and run OCR recognition through workers.',
    usesWorkerRaster: true,
    usesWorkerOcr: true,
    recommendedFor: 'Large scanned PDFs and heavy OCR sessions.',
  },
];

export interface OcrPipelineCapabilities {
  workerSupported: boolean;
  rasterWorkerSupported: boolean;
  ocrWorkerSupported: boolean;
}

export interface ResolveOcrPipelineModeInput {
  requestedMode: OcrPipelineMode;
  capabilities?: Partial<OcrPipelineCapabilities>;
}

export interface ResolvedOcrPipelineMode {
  requestedMode: OcrPipelineMode;
  effectiveMode: OcrPipelineMode;
  option: OcrPipelineModeOption;
  diagnostics: OcrPipelineModeDiagnostic[];
}

export interface OcrPipelineModeDiagnostic {
  level: 'info' | 'warning' | 'error';
  code:
    | 'OCR_PIPELINE_MODE_READY'
    | 'OCR_PIPELINE_WORKER_UNAVAILABLE'
    | 'OCR_PIPELINE_RASTER_WORKER_UNAVAILABLE'
    | 'OCR_PIPELINE_FALLBACK_TO_MAIN';
  message: string;
}

export interface RunOcrPipelineInput {
  id: string;
  documentFingerprint: string;
  engineId: string;
  requestedProfileId: OcrProfileId;
  languageHints?: readonly string[];
  recognition?: OcrRecognitionSettings;
  forceOcr?: boolean;

  mode: OcrPipelineMode;
  pdfBytes?: Uint8Array | null;
  explicitPages?: OcrEnginePageInput[];
  pageIndexes: number[];

  rasterScale: number;
  maxCanvasPixels: number;
  preprocessing?: OcrPreprocessingOptions;

  signal?: AbortSignal;
  workerClient?: Pick<OcrWorkerClient, 'recognizePages' | 'dispose'>;
  rasterWorkerClient?: Pick<OcrRasterWorkerClient, 'rasterizePages' | 'dispose'>;
  workerTimeoutMs?: number;
  disposeWorkerClientAfterRun?: boolean;
  disposeRasterWorkerClientAfterRun?: boolean;

  onProgress?: (snapshot: OcrJobRunnerSnapshot) => void;
  onRasterProgress?: (message: string) => void;
  capabilities?: Partial<OcrPipelineCapabilities>;
}

export interface RunOcrPipelineResult {
  mode: ResolvedOcrPipelineMode;
  pageInputs: OcrEnginePageInput[];
  result: OcrDocumentResult;
}

export function getDefaultOcrPipelineCapabilities(): OcrPipelineCapabilities {
  const workerSupported = typeof Worker !== 'undefined';

  return {
    workerSupported,
    rasterWorkerSupported: workerSupported,
    ocrWorkerSupported: workerSupported,
  };
}

export function getOcrPipelineModeOption(
  mode: OcrPipelineMode,
): OcrPipelineModeOption {
  return OCR_PIPELINE_MODE_OPTIONS.find((option) => option.id === mode)
    ?? OCR_PIPELINE_MODE_OPTIONS[0];
}

export function resolveOcrPipelineMode(
  input: ResolveOcrPipelineModeInput,
): ResolvedOcrPipelineMode {
  const capabilities: OcrPipelineCapabilities = {
    ...getDefaultOcrPipelineCapabilities(),
    ...input.capabilities,
  };

  const diagnostics: OcrPipelineModeDiagnostic[] = [];
  let effectiveMode = input.requestedMode;

  if (input.requestedMode === 'worker-ocr' && !capabilities.ocrWorkerSupported) {
    effectiveMode = 'main';
    diagnostics.push({
      level: 'warning',
      code: 'OCR_PIPELINE_WORKER_UNAVAILABLE',
      message: 'OCR worker is unavailable. Falling back to main-thread OCR.',
    });
  }

  if (input.requestedMode === 'worker-raster-worker-ocr') {
    if (!capabilities.rasterWorkerSupported || !capabilities.ocrWorkerSupported) {
      effectiveMode = capabilities.ocrWorkerSupported ? 'worker-ocr' : 'main';

      diagnostics.push({
        level: 'warning',
        code: 'OCR_PIPELINE_RASTER_WORKER_UNAVAILABLE',
        message: 'Full worker raster/OCR pipeline is unavailable. Falling back to the safest available OCR pipeline.',
      });
    }
  }

  if (effectiveMode !== input.requestedMode) {
    diagnostics.push({
      level: 'info',
      code: 'OCR_PIPELINE_FALLBACK_TO_MAIN',
      message: `OCR pipeline fallback applied: ${input.requestedMode} → ${effectiveMode}.`,
    });
  }

  diagnostics.push({
    level: 'info',
    code: 'OCR_PIPELINE_MODE_READY',
    message: `OCR pipeline mode ready: ${getOcrPipelineModeOption(effectiveMode).label}.`,
  });

  return {
    requestedMode: input.requestedMode,
    effectiveMode,
    option: getOcrPipelineModeOption(effectiveMode),
    diagnostics,
  };
}

export async function runOcrPipeline(
  input: RunOcrPipelineInput,
): Promise<RunOcrPipelineResult> {
  const resolvedMode = resolveOcrPipelineMode({
    requestedMode: input.mode,
    capabilities: input.capabilities,
  });

  const pageInputs = await resolveOcrPipelinePageInputs(input, resolvedMode.effectiveMode);

  const result = await runOcrPipelineRecognition({
    ...input,
    mode: resolvedMode.effectiveMode,
    pageInputs,
  });

  return {
    mode: resolvedMode,
    pageInputs,
    result,
  };
}

export async function resolveOcrPipelinePageInputs(
  input: RunOcrPipelineInput,
  effectiveMode: OcrPipelineMode,
): Promise<OcrEnginePageInput[]> {
  if (input.explicitPages && input.explicitPages.length > 0) {
    return input.explicitPages;
  }

  if (!input.pdfBytes) {
    return createPlaceholderOcrPageInputs(input.pageIndexes);
  }

  return rasterizeForOcrWithOptionalWorker({
    pdfBytes: input.pdfBytes,
    pageIndexes: input.pageIndexes,
    scale: input.rasterScale,
    maxCanvasPixels: input.maxCanvasPixels,
    preprocessing: input.preprocessing,
    forceOcr: Boolean(input.forceOcr || input.requestedProfileId === 'force-ocr'),
    skipNativePageRaster: true,
    useWorker: effectiveMode === 'worker-raster-worker-ocr',
    workerClient: input.rasterWorkerClient,
    disposeClientAfterRun: input.disposeRasterWorkerClientAfterRun ?? false,
    requestTimeoutMs: input.workerTimeoutMs,
    signal: input.signal,
    onProgress: (progress) => {
      input.onRasterProgress?.(rasterWorkerProgressToMessage(progress));
    },
  });
}

export async function runOcrPipelineRecognition(
  input: RunOcrPipelineInput & {
    pageInputs: OcrEnginePageInput[];
  },
): Promise<OcrDocumentResult> {
  if (input.mode === 'worker-ocr' || input.mode === 'worker-raster-worker-ocr') {
    const retained=new Map<number,OcrPageResult>();
    const requested=new Set(input.pageInputs.map(page=>page.pageIndex));
    try {
    const result = await runWorkerOcrJob({
      id: input.id,
      documentFingerprint: input.documentFingerprint,
      engineId: input.engineId,
      requestedProfileId: input.requestedProfileId,
      languageHints: input.languageHints,
      recognition: input.recognition,
      forceOcr: input.forceOcr,
      pages: input.pageInputs,
      signal: input.signal,
      workerClient: input.workerClient,
      disposeClientAfterRun: input.disposeWorkerClientAfterRun ?? !input.workerClient,
      requestTimeoutMs: input.workerTimeoutMs,
      retainSnapshots:false,
      onProgress: snapshot=>{
        assertOcrOutput(snapshot.partialResult);
        if(snapshot.partialResult.documentFingerprint!==input.documentFingerprint)return;
        for(const page of snapshot.partialResult.pages){
          const index=page.pageIndex??page.pageNumber-1;
          const usable = Boolean(page.words?.some(w=>w.text.trim()) || page.blocks.some(b=>b.text?.trim()
            || b.type==='table' && b.rows?.some(row=>row.cells.some(c=>c.text.trim()))));
          if(requested.has(index)&&(['success','complete','skipped'].includes(page.status)
            || page.status==='partial'&&usable))retained.set(index,page);
        }
        input.onProgress?.(snapshot);
      },
    });

    if(result.result.documentFingerprint!==input.documentFingerprint)throw new Error('OCR worker returned another document.');
    return result.result;
    }catch(cause){
      if(input.signal?.aborted||cause instanceof Error&&/abort|cancel/i.test(cause.message))throw cause;
      // Never repeat completed pages. Keep usable partial pages too; the
      // existing coverage retry mechanism can explicitly revisit them later.
      const remaining=input.pageInputs.filter(page=>!retained.has(page.pageIndex));
      const warning={level:'warning' as const,code:'OCR_PIPELINE_FALLBACK_TO_MAIN' as const,message:'OCR worker unavailable; retained '+retained.size+' page result(s), retrying unfinished pages: '+String(cause)};
      const engineId=canRunOcrEngine(input.engineId)?input.engineId:'tesseract-js';
      const merge=(doc:OcrDocumentResult):OcrDocumentResult=>{
        const pages=new Map(retained);
        for(const page of doc.pages){const index=page.pageIndex??page.pageNumber-1;if(requested.has(index)&&!pages.has(index))pages.set(index,page);}
        return {...doc,pages:[...pages.values()].sort((a,b)=>(a.pageIndex??a.pageNumber-1)-(b.pageIndex??b.pageNumber-1)),diagnostics:[warning,...doc.diagnostics]};
      };
      if(!remaining.length)return merge({documentFingerprint:input.documentFingerprint,createdAt:new Date().toISOString(),engineId,profileId:input.requestedProfileId,pages:[],diagnostics:[]});
      const recovered=await runOcrJob({id:input.id,documentFingerprint:input.documentFingerprint,engineId,
        requestedProfileId:input.requestedProfileId,languageHints:input.languageHints,recognition:input.recognition,forceOcr:input.forceOcr,
        selectedPageIndexes:remaining.map(page=>page.pageIndex),pages:remaining,signal:input.signal,
        onProgress:snapshot=>input.onProgress?.({...snapshot,partialResult:merge(snapshot.partialResult),job:{...snapshot.job,progress:{...snapshot.job.progress!,totalPages:requested.size,completedPages:retained.size+(snapshot.job.progress?.completedPages??0)}}})});
      return merge(recovered.result);
    }
  }

  const final=await runOcrJob({
    id:input.id,documentFingerprint:input.documentFingerprint,engineId:input.engineId,
    requestedProfileId:input.requestedProfileId,languageHints:input.languageHints,recognition:input.recognition,
    forceOcr:input.forceOcr,selectedPageIndexes:input.pageIndexes,pages:input.pageInputs,signal:input.signal,onProgress:input.onProgress,
  });
  return final.result;
}

export function createPlaceholderOcrPageInputs(
  pageIndexes: number[],
): OcrEnginePageInput[] {
  return pageIndexes.map((pageIndex) => ({
    pageIndex,
    imageBytes: new Uint8Array([1, 2, 3]),
    width: 595,
    height: 842,
    imageCount: 1,
  }));
}
