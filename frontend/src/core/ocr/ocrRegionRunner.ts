
import { assertOcrOutput, canRunOcrEngine } from './ocrOutputPolicy';
import type { OcrEnginePageInput, OcrEngineRegistry } from './engines/ocrEngineContract';
import { defaultOcrEngineRegistry } from './engines/ocrEngineRegistry';
import type { OcrProfile, OcrProfileId } from './ocrProfiles';
import { getOcrProfile } from './ocrProfiles';
import type {
  OcrDocumentResult,
  OcrPageResult,
  OcrDiagnostic,
} from './types';
import type {
  OcrRegion,
  OcrRegionResult,
} from './ocrRegionModel';
import {
  createOcrRegionResult,
  validateOcrRegion,
} from './ocrRegionModel';
import type {
  OcrRegionToWriterOptions,
  OcrRegionToWriterResult,
} from './ocrRegionToWriter';
import {
  ocrRegionResultToWriterElement,
} from './ocrRegionToWriter';

export interface RunOcrRegionInput {
  documentFingerprint: string;
  region: OcrRegion;
  page: OcrEnginePageInput;
  engineId?: string;
  profileId?: OcrProfileId;
  recognition?: Partial<Pick<OcrProfile, 'multiPass' | 'domainLexicon' | 'preserveInterwordSpaces' | 'languageHints'>>;
  registry?: OcrEngineRegistry;
  signal?: AbortSignal;
  /** Ordered alternatives; test fixtures are never selected automatically. */
  fallbackEngineIds?: readonly string[];
}

export interface OcrRegionRunnerResult {
  region: OcrRegion;
  profile: OcrProfile;
  pageResult: OcrPageResult;
  documentResult: OcrDocumentResult;
  regionResult: OcrRegionResult;
  diagnostics: OcrDiagnostic[];
}

export interface RunOcrRegionAndConvertInput extends RunOcrRegionInput {
  writerOptions: OcrRegionToWriterOptions;
}

export interface OcrRegionRunAndConvertResult {
  run: OcrRegionRunnerResult;
  writer: OcrRegionToWriterResult;
}

export class OcrRegionRunnerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OcrRegionRunnerError';
  }
}

export class OcrRegionRunCancelledError extends Error {
  constructor() {
    super('OCR region run was cancelled.');
    this.name = 'OcrRegionRunCancelledError';
  }
}

export async function runOcrRegion(
  input: RunOcrRegionInput,
): Promise<OcrRegionRunnerResult> {
  throwIfCancelled(input.signal);

  const isTest = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
  const defaultEngine = isTest ? 'mock' : 'tesseract-js';
  const registry = input.registry ?? defaultOcrEngineRegistry;
  const engineId = input.engineId ?? defaultEngine;
  const candidates = [...new Set([engineId, ...(input.fallbackEngineIds ?? ['tesseract-js'])])]
    .filter(id => id===engineId || !['mock','demo-fixture'].includes(id))
    .flatMap(id => {const engine=canRunOcrEngine(id)?registry.getEngine(id):null;return engine?[engine]:[];});
  if(!candidates.length)throw new OcrRegionRunnerError(`OCR engine not found: ${engineId}`);

  const validation = validateOcrRegion(input.region, {
    pageIndex: input.page.pageIndex,
    width: input.page.width,
    height: input.page.height,
    region: input.page.region,
  });

  if (!validation.valid) {
    throw new OcrRegionRunnerError(
      validation.diagnostics[0]?.message ?? 'Invalid OCR region.',
    );
  }

  const profile: OcrProfile = {
    ...getOcrProfile(input.profileId ?? inferOcrRegionProfileId(input.region)),
    ...input.recognition,
  };

  const pageInput: OcrEnginePageInput = {
    ...input.page,
    region: input.region.bbox,
  };

  throwIfCancelled(input.signal);

  const attemptWarnings:OcrDiagnostic[]=[];
  let selected: {documentResult:OcrDocumentResult;pageResult:OcrPageResult;regionResult:OcrRegionResult}|undefined;
  let failureMessage='OCR recognition did not finish.';
  for(const engine of candidates){
    try{
      const documentResult=await engine.recognize({documentFingerprint:input.documentFingerprint,profile,pages:[pageInput],abortSignal:input.signal});
      throwIfCancelled(input.signal);
      assertOcrOutput(documentResult);
      if(documentResult.documentFingerprint!==input.documentFingerprint)throw new Error('OCR result belongs to a different document.');
      const pageResult=documentResult.pages.find(page=>page.pageIndex===input.page.pageIndex);
      if(!pageResult)throw new Error('OCR engine returned no result for region page '+input.page.pageIndex+'.');
      const regionResult=createOcrRegionResult({region:input.region,pageResult});
      const usable=Boolean(regionResult.text||regionResult.blocks.some(block=>block.type==='table'));
      const failure=[...(pageResult.diagnostics??[]),...documentResult.diagnostics].find(d=>d.level==='error'&&d.code==='OCR_ENGINE_FAILED'&&(d.pageIndex===undefined||d.pageIndex===input.page.pageIndex));
      if(!['success','complete','partial'].includes(pageResult.status)||failure||pageResult.status==='partial'&&!usable){
        if(!usable)throw new Error(failure?.message??'OCR recognition did not finish (page status: '+pageResult.status+').');
        const partial={...pageResult,status:'partial' as const};
        selected={documentResult,pageResult:partial,regionResult:{...regionResult,pageResult:partial}};
        attemptWarnings.push({level:'warning',code:'OCR_ENGINE_FAILED',pageIndex:input.page.pageIndex,message:'Available partial reading retained: '+(failure?.message??pageResult.status)});
        break;
      }
      selected={documentResult,pageResult,regionResult};break;
    }catch(cause){
      throwIfCancelled(input.signal);
      failureMessage=cause instanceof Error?cause.message:String(cause);
      attemptWarnings.push({level:'warning',code:'OCR_ENGINE_FAILED',pageIndex:input.page.pageIndex,message:engine.id+': '+failureMessage});
    }
  }
  if(!selected)throw new OcrRegionRunnerError(failureMessage);
  const {documentResult,pageResult,regionResult}=selected;
  if(documentResult.engineId!==engineId)attemptWarnings.push({level:'warning',code:'OCR_ENGINE_FAILED',pageIndex:input.page.pageIndex,message:'Requested engine '+engineId+' unavailable or failed; used '+documentResult.engineId+'.'});

  const diagnostics: OcrDiagnostic[] = [
    ...attemptWarnings,
    ...(validation.diagnostics ?? []),
    ...(documentResult.diagnostics ?? []),
    ...(pageResult.diagnostics ?? []),
    ...(regionResult.diagnostics ?? []),
  ];

  return {
    region: input.region,
    profile,
    pageResult,
    documentResult,
    regionResult: {
      ...regionResult,
      recognitionEngineId:documentResult.engineId,
      diagnostics,
    },
    diagnostics,
  };
}

export async function runOcrRegionAndConvertToWriter(
  input: RunOcrRegionAndConvertInput,
): Promise<OcrRegionRunAndConvertResult> {
  const run = await runOcrRegion(input);

  return {
    run,
    writer: ocrRegionResultToWriterElement(
      run.regionResult,
      input.writerOptions,
    ),
  };
}

export function inferOcrRegionProfileId(
  region: OcrRegion,
): OcrProfileId {
  if (region.mode === 'table') {
    return 'table-heavy';
  }

  if (region.mode === 'metadata') {
    return 'engineering-drawing';
  }

  return 'region-only';
}

export function inferWriterOutputModeFromRegion(
  region: OcrRegion,
): OcrRegionToWriterOptions['outputMode'] {
  if (region.mode === 'table') {
    return 'tableBox';
  }

  if (region.mode === 'note') {
    return 'richNote';
  }

  if (region.mode === 'review') {
    return 'reviewLabel';
  }

  return 'richTextBox';
}

function throwIfCancelled(
  signal: AbortSignal | undefined,
): void {
  if (signal?.aborted) {
    throw new OcrRegionRunCancelledError();
  }
}
