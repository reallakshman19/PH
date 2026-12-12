import { decodeChartDraft } from '../chart/chartCodec';
import { isOcrTestRuntime, ocrOutputIssue, UNVERIFIED_OCR_NOTICE } from './ocrOutputPolicy';
import JSZip from 'jszip';
import type { OcrDocumentResult, OcrBlock, OcrTableBlock } from './types';
import {cloneScanBoundaryCorrection} from './preprocessing/scanSourceGeometry';
import {cloneNumericCellAlternative} from './engines/normalizedCellEvidence';
import {cloneNumericFractionEvidence} from './engines/numericFractionEvidence';
import {cloneRasterWordEvidence,cloneRasterLineBaseline} from './engines/rasterSymbolEvidence';
import { cloneOcrAffineTransform, cloneNativeLineBaseline } from './ocrViewportGeometry';
import {cloneNativeStoredReadingReferences} from './nativeStoredReadingRefs';
import type { OcrCorrection } from './ocrCorrections';
import { isOcrRegionImageCleanup, type OcrRegion } from './ocrRegionModel';
import type { OcrWriterInsertionQueueState } from './ocrWriterInsertion';
import {
  JSZipProjectArchiveReader,
  type ProjectArchiveReader,
} from '@/core/admission/zip/projectArchiveReader';
import { ZipBoundedExtractionError } from '@/core/admission/zip/zipExtractionEvidence';

export interface OcrProjectArchiveV1 {
  schema: 'pdf-hub-ocr-project';
  schemaVersion: 1;
  documentFingerprint: string;
  createdAt: string;
  updatedAt: string;
  files: {
    result: 'ocr/result.json';
    corrections: 'ocr/corrections.json';
    regions: 'ocr/regions.json';
    writerInsertionQueue: 'ocr/writer-insertion-queue.json';
  };
  counts: {
    pages: number;
    corrections: number;
    regions: number;
    writerInsertionCandidates: number;
  };
}

export interface OcrProjectPayloadV1 {
  /** In-memory admission diagnostic; never serialized as archive metadata. */
  admissionNotice?: string;
  manifest: OcrProjectArchiveV1;
  result: OcrDocumentResult | null;
  corrections: OcrCorrection[];
  regions: OcrRegion[];
  writerInsertionQueue: OcrWriterInsertionQueueState;
}

export interface CreateOcrProjectPayloadInput {
  documentFingerprint: string;
  result?: OcrDocumentResult | null;
  corrections?: OcrCorrection[];
  regions?: OcrRegion[];
  writerInsertionQueue?: OcrWriterInsertionQueueState | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface OcrProjectCodecValidationResult {
  valid: boolean;
  diagnostics: Array<{
    level: 'info' | 'warning' | 'error';
    code:
      | 'VALID_OCR_PROJECT'
      | 'INVALID_OCR_PROJECT_SCHEMA'
      | 'INVALID_OCR_PROJECT_VERSION'
      | 'MISSING_DOCUMENT_FINGERPRINT'
      | 'MISMATCHED_DOCUMENT_FINGERPRINT'
      | 'MISSING_OCR_FILE'
      | 'INVALID_OCR_JSON';
    message: string;
  }>;
}

export const OCR_PROJECT_MANIFEST_PATH = 'ocr/manifest.json';

export function createOcrProjectPayload(
  input: CreateOcrProjectPayloadInput,
): OcrProjectPayloadV1 {
  const now = new Date().toISOString();
  const createdAt = input.createdAt ?? now;
  const updatedAt = input.updatedAt ?? now;

  const result = input.result
    ? normalizeOcrDocumentResultFingerprint(
        input.result,
        input.documentFingerprint,
      )
    : null;

  const corrections = (input.corrections ?? []).map((correction) => ({
    ...correction,
    documentFingerprint: input.documentFingerprint,
    bbox: { ...correction.bbox },
  }));

  const regions = (input.regions ?? []).map((region) => ({
    ...region,
    documentFingerprint: input.documentFingerprint,
    bbox: { ...region.bbox },
    chartDraft: decodeChartDraft(region.chartDraft)??undefined,
  }));

  const writerInsertionQueue = {
    candidates: [
      ...(input.writerInsertionQueue?.candidates ?? []),
    ].map((candidate) => ({
      ...candidate,
      element: {
        ...candidate.element,
        documentFingerprint: input.documentFingerprint,
        rect: { ...candidate.element.rect },
        style: { ...candidate.element.style },
        assetIds: candidate.element.assetIds
          ? [...candidate.element.assetIds]
          : undefined,
      },
      diagnostics: candidate.diagnostics.map((diagnostic) => ({
        ...diagnostic,
      })),
    })),
  };

  const manifest: OcrProjectArchiveV1 = {
    schema: 'pdf-hub-ocr-project',
    schemaVersion: 1,
    documentFingerprint: input.documentFingerprint,
    createdAt,
    updatedAt,
    files: {
      result: 'ocr/result.json',
      corrections: 'ocr/corrections.json',
      regions: 'ocr/regions.json',
      writerInsertionQueue: 'ocr/writer-insertion-queue.json',
    },
    counts: {
      pages: result?.pages.length ?? 0,
      corrections: corrections.length,
      regions: regions.length,
      writerInsertionCandidates: writerInsertionQueue.candidates.length,
    },
  };

  return {
    manifest,
    result,
    corrections,
    regions,
    writerInsertionQueue,
  };
}

export async function writeOcrProjectPayloadToZip(
  zip: JSZip,
  input: OcrProjectPayloadV1,
): Promise<void> {
  const blocked = ocrOutputIssue(input.result) || (!isOcrTestRuntime() && input.result
    && input.result.documentFingerprint !== input.manifest.documentFingerprint);
  const payload = blocked ? {
    ...input, result: null, corrections: [], writerInsertionQueue: { candidates: [] },
    manifest: { ...input.manifest, counts: { ...input.manifest.counts, pages: 0, corrections: 0, writerInsertionCandidates: 0 } },
  } : input;
  const validation = validateOcrProjectPayload(payload);

  if (!validation.valid) {
    throw new Error(validation.diagnostics.find((diagnostic) => diagnostic.level === 'error')?.message ?? 'Invalid OCR project payload.');
  }

  zip.file(OCR_PROJECT_MANIFEST_PATH, JSON.stringify(payload.manifest, null, 2));
  zip.file(payload.manifest.files.result, JSON.stringify(payload.result, null, 2));
  zip.file(payload.manifest.files.corrections, JSON.stringify(payload.corrections, null, 2));
  zip.file(payload.manifest.files.regions, JSON.stringify(payload.regions, null, 2));
  zip.file(
    payload.manifest.files.writerInsertionQueue,
    JSON.stringify(payload.writerInsertionQueue, null, 2),
  );
}

export async function readOcrProjectPayloadFromZip(
  zip: JSZip,
): Promise<OcrProjectPayloadV1 | null> {
  return readOcrProjectPayloadFromReader(new JSZipProjectArchiveReader(zip));
}

export async function readOcrProjectPayloadFromReader(
  reader: ProjectArchiveReader,
): Promise<OcrProjectPayloadV1 | null> {
  if (!reader.has(OCR_PROJECT_MANIFEST_PATH)) {
    return null;
  }

  const manifest = await readOcrJsonFile<OcrProjectArchiveV1>(
    reader,
    OCR_PROJECT_MANIFEST_PATH,
  );

  validateOcrProjectManifestOrThrow(manifest);

  const result = await readOcrJsonFile<OcrDocumentResult | null>(
    reader,
    manifest.files.result,
  );

  const corrections = await readOcrJsonFile<OcrCorrection[]>(
    reader,
    manifest.files.corrections,
  );

  const regions = await readOcrJsonFile<OcrRegion[]>(
    reader,
    manifest.files.regions,
  );

  const writerInsertionQueue = await readOcrJsonFile<OcrWriterInsertionQueueState>(
    reader,
    manifest.files.writerInsertionQueue,
  );

  const matchesSource = (fingerprint: string) => fingerprint === manifest.documentFingerprint;
  const mismatchedResult = Boolean(result && (!matchesSource(result.documentFingerprint)
    || (result.coverage && !matchesSource(result.coverage.documentFingerprint))));
  const ownCorrections = mismatchedResult ? [] : corrections.filter(c => matchesSource(c.documentFingerprint));
  const ownRegions = regions.filter(r => matchesSource(r.documentFingerprint));
  const ownCandidates = writerInsertionQueue.candidates.filter(c => matchesSource(c.element.documentFingerprint));
  const detached = mismatchedResult || ownCorrections.length !== corrections.length
    || ownRegions.length !== regions.length || ownCandidates.length !== writerInsertionQueue.candidates.length;
  const payload: OcrProjectPayloadV1 = {
    ...(detached ? { admissionNotice: mismatchedResult ? UNVERIFIED_OCR_NOTICE
      : UNVERIFIED_OCR_NOTICE + ' Foreign source OCR records were not attached; the original archive is unchanged.' } : {}),
    manifest: { ...manifest, counts: { pages: mismatchedResult ? 0 : result?.pages.length ?? 0,
      corrections: ownCorrections.length, regions: ownRegions.length, writerInsertionCandidates: ownCandidates.length } },
    result: result && !mismatchedResult
      ? normalizeOcrDocumentResultFingerprint(
          result,
          manifest.documentFingerprint,
        )
      : null,
    corrections: ownCorrections.map((correction) => ({
      ...correction,
      documentFingerprint: manifest.documentFingerprint,
      bbox: { ...correction.bbox },
    })),
    regions: ownRegions.map((region) => ({
      ...region,
      documentFingerprint: manifest.documentFingerprint,
      bbox: { ...region.bbox },
      chartDraft: decodeChartDraft(region.chartDraft)??undefined,
    })),
    writerInsertionQueue: {
      candidates: ownCandidates.map((candidate) => ({
        ...candidate,
        element: {
          ...candidate.element,
          documentFingerprint: manifest.documentFingerprint,
          rect: { ...candidate.element.rect },
          style: { ...candidate.element.style },
          assetIds: candidate.element.assetIds
            ? [...candidate.element.assetIds]
            : undefined,
        },
        diagnostics: candidate.diagnostics.map((diagnostic) => ({
          ...diagnostic,
        })),
      })),
    },
  };

  const validation = validateOcrProjectPayload(payload);

  if (!validation.valid) {
    throw new Error(validation.diagnostics.find((diagnostic) => diagnostic.level === 'error')?.message ?? 'Invalid OCR project payload.');
  }

  return payload;
}

export function validateOcrProjectPayload(
  payload: OcrProjectPayloadV1,
): OcrProjectCodecValidationResult {
  const diagnostics: OcrProjectCodecValidationResult['diagnostics'] = [];

  validateOcrProjectManifest(payload.manifest).diagnostics.forEach(
    (diagnostic) => diagnostics.push(diagnostic),
  );

  if (payload.result && payload.result.documentFingerprint !== payload.manifest.documentFingerprint) {
    diagnostics.push({
      level: 'error',
      code: 'MISMATCHED_DOCUMENT_FINGERPRINT',
      message: 'OCR result documentFingerprint does not match OCR manifest.',
    });
  }

  for (const correction of payload.corrections) {
    if (correction.documentFingerprint !== payload.manifest.documentFingerprint) {
      diagnostics.push({
        level: 'error',
        code: 'MISMATCHED_DOCUMENT_FINGERPRINT',
        message: `OCR correction documentFingerprint mismatch: ${correction.id}`,
      });
    }
  }

  for (const region of payload.regions) {
    if (region.documentFingerprint !== payload.manifest.documentFingerprint) {
      diagnostics.push({
        level: 'error',
        code: 'MISMATCHED_DOCUMENT_FINGERPRINT',
        message: `OCR region documentFingerprint mismatch: ${region.id}`,
      });
    }
    if (region.imageCleanup !== undefined && !isOcrRegionImageCleanup(region.imageCleanup)) {
      diagnostics.push({
        level: 'error',
        code: 'INVALID_OCR_JSON',
        message: `Invalid image cleanup for OCR region: ${region.id}`,
      });
    }
  }

  for (const candidate of payload.writerInsertionQueue.candidates) {
    if (candidate.element.documentFingerprint !== payload.manifest.documentFingerprint) {
      diagnostics.push({
        level: 'error',
        code: 'MISMATCHED_DOCUMENT_FINGERPRINT',
        message: `OCR insertion candidate documentFingerprint mismatch: ${candidate.id}`,
      });
    }
  }

  if (!diagnostics.some((diagnostic) => diagnostic.level === 'error')) {
    diagnostics.push({
      level: 'info',
      code: 'VALID_OCR_PROJECT',
      message: 'OCR project payload is valid.',
    });
  }

  return {
    valid: !diagnostics.some((diagnostic) => diagnostic.level === 'error'),
    diagnostics,
  };
}

export function validateOcrProjectManifest(
  manifest: OcrProjectArchiveV1,
): OcrProjectCodecValidationResult {
  const diagnostics: OcrProjectCodecValidationResult['diagnostics'] = [];

  if (manifest.schema !== 'pdf-hub-ocr-project') {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_PROJECT_SCHEMA',
      message: `Unsupported OCR project schema: ${String(manifest.schema)}`,
    });
  }

  if (manifest.schemaVersion !== 1) {
    diagnostics.push({
      level: 'error',
      code: 'INVALID_OCR_PROJECT_VERSION',
      message: `Unsupported OCR project schemaVersion: ${String(manifest.schemaVersion)}`,
    });
  }

  if (!manifest.documentFingerprint) {
    diagnostics.push({
      level: 'error',
      code: 'MISSING_DOCUMENT_FINGERPRINT',
      message: 'OCR project manifest is missing documentFingerprint.',
    });
  }

  if (!diagnostics.some((diagnostic) => diagnostic.level === 'error')) {
    diagnostics.push({
      level: 'info',
      code: 'VALID_OCR_PROJECT',
      message: 'OCR project manifest is valid.',
    });
  }

  return {
    valid: !diagnostics.some((diagnostic) => diagnostic.level === 'error'),
    diagnostics,
  };
}

function validateOcrProjectManifestOrThrow(
  manifest: OcrProjectArchiveV1,
): void {
  const validation = validateOcrProjectManifest(manifest);

  if (!validation.valid) {
    throw new Error(validation.diagnostics[0]?.message ?? 'Invalid OCR project manifest.');
  }
}

async function readOcrJsonFile<T>(
  reader: ProjectArchiveReader,
  path: string,
): Promise<T> {
  if (!reader.has(path)) {
    throw new Error(`OCR project ZIP missing required file: ${path}`);
  }

  try {
    return JSON.parse(await reader.readText(path)) as T;
  } catch (error) {
    if (error instanceof ZipBoundedExtractionError) throw error;
    throw new Error(
      error instanceof Error
        ? `Invalid OCR JSON file ${path}: ${error.message}`
        : `Invalid OCR JSON file ${path}.`,
    );
  }
}

export function normalizeOcrDocumentResultFingerprint(
  result: OcrDocumentResult,
  documentFingerprint: string,
): OcrDocumentResult {
  return {
    ...result,
    documentFingerprint,
    ...(result.coverage
      ? {
          coverage: {
            ...result.coverage,
            documentFingerprint,
            requestedPageIndexes: [...result.coverage.requestedPageIndexes],
            requestedPageIds: result.coverage.requestedPageIds
              ? [...result.coverage.requestedPageIds]
              : undefined,
            outcomes: result.coverage.outcomes.map((outcome) => ({ ...outcome })),
            counts: { ...result.coverage.counts },
          },
        }
      : {}),
    pages: result.pages.map((page) => {
      const viewportTransform = cloneOcrAffineTransform(page.viewportTransform);
      return {
        ...page,
        ...(viewportTransform ? { viewportTransform } : {}),
        rasterNumericFractions:page.pageType==='scanned'&&page.geometryProvenance==='pdf-user-space-v2'?cloneNumericFractionEvidence(page.rasterNumericFractions):undefined,
        scanBoundaryCorrection:page.geometryProvenance==='pdf-user-space-v2'?cloneScanBoundaryCorrection(page.scanBoundaryCorrection):undefined,
        nativeStoredReadingReferences:cloneNativeStoredReadingReferences(page.nativeStoredReadingReferences),
        ...(page.sourceImageRegions?{sourceImageRegions:page.sourceImageRegions.map(region=>({...region}))}:{}),
        ...(page.scanAnalysisImageRegions?{scanAnalysisImageRegions:page.scanAnalysisImageRegions.map(region=>({...region}))}:{}),
        unlocatedText: Array.isArray(page.unlocatedText) ? page.unlocatedText.filter((text) => typeof text === 'string') : undefined,
        words: page.words?.map((word) => ({
        ...word,
        bbox: { ...word.bbox },
        scanAnalysisBox:word.scanAnalysisBox?{...word.scanAnalysisBox}:undefined,
        rasterEvidence:page.geometryProvenance==='pdf-user-space-v2'&&word.source!=='native-pdf'?cloneRasterWordEvidence(word.rasterEvidence):undefined,
        ...(word.engineeringScriptAlternative?{engineeringScriptAlternative:{...word.engineeringScriptAlternative,raised:[...word.engineeringScriptAlternative.raised],lowered:[...word.engineeringScriptAlternative.lowered]}}:{}),
      })),
      lines: page.lines?.map((line) => ({
        ...line,
        bbox: { ...line.bbox },
        scanAnalysisBox:line.scanAnalysisBox?{...line.scanAnalysisBox}:undefined,
        wordIds: [...line.wordIds],
        rasterBaseline:page.geometryProvenance==='pdf-user-space-v2'&&line.source!=='native-pdf'?cloneRasterLineBaseline(line.rasterBaseline):undefined,
        nativeBaseline: page.geometryProvenance==='pdf-user-space-v2'&&line.source==='native-pdf'?cloneNativeLineBaseline(line.nativeBaseline):undefined,
      })),
      blocks: page.blocks.map((block) => {
        if (block.type === 'table') {
          const tableBlock = block as OcrTableBlock;
          return {
            ...tableBlock,
            rect:{...tableBlock.rect},
            scanAnalysisBox:tableBlock.scanAnalysisBox?{...tableBlock.scanAnalysisBox}:undefined,
            ...(tableBlock.nativeTextRuns?{nativeTextRuns:tableBlock.nativeTextRuns.map(run=>({...run}))}:{}),
            ...(tableBlock.readingWarnings?{readingWarnings:[...tableBlock.readingWarnings]}:{}),
            bbox: tableBlock.bbox ? { ...tableBlock.bbox } : undefined,
            lineIds: tableBlock.lineIds ? [...tableBlock.lineIds] : undefined,
            wordIds: tableBlock.wordIds ? [...tableBlock.wordIds] : undefined,
            rows: tableBlock.rows.map((row) => ({
              ...row,
              cells: row.cells.map((cell) => ({
                ...cell,
                rasterNumericAlternative:cloneNumericCellAlternative(cell.rasterNumericAlternative),
                bbox: { ...cell.bbox },
                scanAnalysisBox:cell.scanAnalysisBox?{...cell.scanAnalysisBox}:undefined,
                ...(cell.wordIds?{wordIds:[...cell.wordIds]}:{}),
                ...(cell.sourceRunIds?{sourceRunIds:[...cell.sourceRunIds]}:{}),
                // A captured save must not share mutable styling or rich text
                // with a live Table Review/Writer edit while ZIP packing yields.
                ...(cell.sourceStyle?{sourceStyle:structuredClone(cell.sourceStyle)}:{}),
                ...(cell.runs?{runs:cell.runs.map(run=>({...run}))}:{}),
              })),
            })),
          } as OcrTableBlock;
        }

        const standardBlock = block as OcrBlock;
        return {
          ...standardBlock,
          rect:{...standardBlock.rect},
          scanAnalysisBox:standardBlock.scanAnalysisBox?{...standardBlock.scanAnalysisBox}:undefined,
          ...(standardBlock.nativeTextRuns?{nativeTextRuns:standardBlock.nativeTextRuns.map(run=>({...run}))}:{}),
          bbox: standardBlock.bbox ? { ...standardBlock.bbox } : undefined,
          lineIds: standardBlock.lineIds ? [...standardBlock.lineIds] : undefined,
          wordIds: standardBlock.wordIds ? [...standardBlock.wordIds] : undefined,
        } as OcrBlock;
      }),
      diagnostics: page.diagnostics?.map((diagnostic) => ({
        ...diagnostic,
      })),
    };
    }),
    diagnostics: result.diagnostics.map((diagnostic) => ({
      ...diagnostic,
    })),
  };
}
