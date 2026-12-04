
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
  const engine = canRunOcrEngine(engineId) ? registry.getEngine(engineId) : null;

  if (!engine) {
    throw new OcrRegionRunnerError(`OCR engine not found: ${engineId}`);
  }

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

  const documentResult = await engine.recognize({
    documentFingerprint: input.documentFingerprint,
    profile,
    pages: [pageInput],
    abortSignal: input.signal,
  });

  throwIfCancelled(input.signal);

  assertOcrOutput(documentResult);

  const pageResult = documentResult.pages.find(
    (page) => page.pageIndex === input.page.pageIndex,
  );

  if (!pageResult) {
    throw new OcrRegionRunnerError(
      `OCR engine returned no result for region page ${input.page.pageIndex}.`,
    );
  }

  const hasRecognitionResult = ['success', 'complete', 'partial'].includes(pageResult.status);
  // A geometry/quality diagnostic can accompany recognized text. Only an
  // engine failure or an unfinished page makes this an execution failure.
  const failure = [
    ...(pageResult.diagnostics ?? []),
    ...(documentResult.diagnostics ?? []),
  ].find((diagnostic) => diagnostic.level === 'error'
    && (diagnostic.code === 'OCR_ENGINE_FAILED' || !hasRecognitionResult)
    && (diagnostic.pageIndex === undefined || diagnostic.pageIndex === input.page.pageIndex));

  if (failure || !hasRecognitionResult) {
    throw new OcrRegionRunnerError(
      failure?.message || `OCR recognition did not finish (page status: ${pageResult.status}).`,
    );
  }

  const regionResult = createOcrRegionResult({
    region: input.region,
    pageResult,
  });

  if (pageResult.status === 'partial' && !regionResult.text
    && !regionResult.blocks.some((block) => block.type === 'table')) {
    throw new OcrRegionRunnerError('OCR recognition returned an incomplete result with no usable content.');
  }

  const diagnostics: OcrDiagnostic[] = [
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
